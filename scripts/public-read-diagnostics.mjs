import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const phases = new Set(["api", "data", "query", "assets", "eligibility", "storage"]);
const endpoints = ["/api/web/access", "/api/notices/published", "/api/awards", "/api/homepage", "/api/me/session"];

function localOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Use an explicit loopback HTTP origin");
  return url;
}

export function parseDiagnosticOptions(args) {
  const options = { samples: 20, concurrency: 1, timeoutMs: 15000, label: "unclassified", output: ".verification/public-read" };
  const allowed = new Set(["api-origin", "web-origin", "web-sha", "samples", "concurrency", "timeout-ms", "label", "output"]);
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]?.replace(/^--/, "");
    if (!args[i]?.startsWith("--") || !allowed.has(key) || !args[i + 1]) throw new Error("Expected a known --option value pair");
    if (key === "samples") options.samples = Number(args[i + 1]);
    else if (key === "concurrency") options.concurrency = Number(args[i + 1]);
    else if (key === "timeout-ms") options.timeoutMs = Number(args[i + 1]);
    else options[key] = args[i + 1];
  }
  if (!Number.isInteger(options.samples) || options.samples < 5 || options.samples > 100 ||
      ![1, 5, 10, 20].includes(options.concurrency) || !Number.isInteger(options.timeoutMs) ||
      options.timeoutMs < 100 || options.timeoutMs > 30000 || !/^[a-z0-9-]{1,64}$/.test(options.label) ||
      !/^[a-f0-9]{40}$/.test(options["web-sha"] ?? "")) throw new Error("Invalid sample budget, label, or companion SHA");
  return { ...options, api: localOrigin(options["api-origin"]), web: localOrigin(options["web-origin"]) };
}

export function readSafeTimings(value) {
  const result = {};
  for (const field of (value ?? "").slice(0, 1024).split(",")) {
    const match = /^\s*([a-z]+);dur=(\d+(?:\.\d+)?)\s*$/.exec(field);
    if (match && phases.has(match[1]) && Number.isFinite(Number(match[2]))) result[match[1]] = Number(match[2]);
  }
  return result;
}

export async function runDiagnostics(options) {
  if (!/^[a-f0-9]{64}$/.test(process.env.API_SERVICE_TOKEN ?? "")) throw new Error("Use the isolated API's API_SERVICE_TOKEN");
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true }).trim();
  const manifest = { apiSha: git("rev-parse", "HEAD"), apiDirty: Boolean(git("status", "--porcelain")),
    companionWebSha: options["web-sha"], companionIdentity: "caller-supplied; verify against running build",
    label: options.label, node: process.version, samplesPerEndpoint: options.samples, concurrency: options.concurrency,
    identity: process.env.DIAGNOSTIC_COOKIE ? "caller-supplied session" : "anonymous", startedAt: new Date().toISOString(),
    scope: "loopback laboratory HTTP; label does not establish cold/warm cache; no browser, production, SQL or cgroup inference" };
  const rows = [];
  for (const endpoint of endpoints) {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(options.concurrency, options.samples) }, async () => {
      while (next < options.samples) {
        const sample = next++;
        const started = performance.now();
        const row = { endpoint, sample, status: null, bodyBytes: 0, headersMs: null, totalMs: null };
        try {
          const response = await fetch(new URL(endpoint, options.api), { redirect: "manual", signal: AbortSignal.timeout(options.timeoutMs),
            headers: { authorization: "Bearer " + process.env.API_SERVICE_TOKEN, "x-forwarded-host": options.web.host,
              "x-forwarded-proto": options.web.protocol.slice(0, -1), "x-forwarded-for": "127.0.0.1",
              ...(process.env.DIAGNOSTIC_COOKIE ? { cookie: process.env.DIAGNOSTIC_COOKIE } : {}) } });
          row.headersMs = performance.now() - started;
          row.status = response.status;
          row.serverTiming = readSafeTimings(response.headers.get("server-timing"));
          const id = response.headers.get("x-request-id");
          row.requestId = /^[a-f0-9-]{36}$/.test(id ?? "") ? id : null;
          const retry = response.headers.get("retry-after");
          row.retryAfter = /^\d{1,6}$/.test(retry ?? "") ? Number(retry) : null;
          if (response.body) for await (const chunk of response.body) {
            row.bodyBytes += chunk.byteLength;
            if (row.bodyBytes > 16 * 1024 * 1024) throw new Error("RESPONSE_LIMIT");
          }
        } catch (error) {
          row.failure = error?.name === "TimeoutError" ? "timeout" : error?.message === "RESPONSE_LIMIT" ? "response-limit" : "request-failed";
        } finally { row.totalMs = performance.now() - started; rows.push(row); }
      }
    }));
  }
  const summary = endpoints.map(endpoint => {
    const samples = rows.filter(row => row.endpoint === endpoint);
    const times = samples.map(row => row.totalMs).sort((a, b) => a - b);
    const percentile = fraction => times[Math.ceil(times.length * fraction) - 1];
    return { endpoint, n: samples.length, serverOrTransportFailures: samples.filter(row => row.failure || row.status >= 500).length,
      non2xx: samples.filter(row => row.status !== null && (row.status < 200 || row.status >= 300)).length,
      statuses: Object.fromEntries([...new Set(samples.map(row => row.status))].map(status => [status, samples.filter(row => row.status === status).length])),
      empiricalP50Ms: percentile(0.5), empiricalP95Ms: times.length >= 20 ? percentile(0.95) : null,
      empiricalP99Ms: times.length >= 100 ? percentile(0.99) : null };
  });
  const directory = path.resolve(options.output);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "samples.json"), JSON.stringify({ manifest, rows, summary }, null, 2));
  console.log(JSON.stringify({ output: path.join(directory, "samples.json"), summary }));
  return { manifest, rows, summary };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await runDiagnostics(parseDiagnosticOptions(process.argv.slice(2))); }
  catch { console.error("Public-read diagnostics failed; check loopback origins, budgets, companion SHA, service identity and output access."); process.exitCode = 1; }
}
