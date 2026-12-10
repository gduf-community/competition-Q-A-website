import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import http2 from "node:http2";
import { gunzipSync, brotliDecompressSync } from "node:zlib";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readSafeTimings } from "./public-read-diagnostics.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const limit = 4 * 1024 * 1024;
const headerNames = ["server", "content-type", "content-encoding", "cache-control", "vary", "etag", "strict-transport-security", "x-content-type-options", "referrer-policy", "retry-after"];
function safeHeaders(headers) {
  const selected = Object.fromEntries(headerNames.filter(name => typeof headers[name] === "string").map(name => [name, headers[name].slice(0, 1024)]));
  return { ...selected, cspPresent: Boolean(headers["content-security-policy"]), serverTiming: readSafeTimings(headers["server-timing"]) };
}

async function readPublic(url, encoding, agent) {
  const started = performance.now();
  const row = { path: url.pathname, acceptEncoding: encoding, status: null, encodedBodyBytes: 0, decodedBodyBytes: null, decodedSha256: null, failure: null };
  return new Promise(resolve => {
    let response, timer, finished = false;
    const chunks = [];
    const finish = failure => {
      if (finished) return; finished = true; clearTimeout(timer);
      if (failure) { row.failure = failure; response?.destroy(); }
      row.totalMs = performance.now() - started;
      resolve({ row, body: row.failure ? null : Buffer.concat(chunks) });
    };
    const client = url.protocol === "https:" ? https : http;
    const request = client.get(url, { agent, headers: { accept: "*/*", "accept-encoding": encoding } }, incoming => {
      response = incoming;
      Object.assign(row, { status: incoming.statusCode, headersMs: performance.now() - started, httpVersion: incoming.httpVersion,
        reusedConnection: request.reusedSocket, tlsVersion: incoming.socket.getProtocol?.() ?? null, alpn: incoming.socket.alpnProtocol || null,
        headers: safeHeaders(incoming.headers) });
      incoming.on("data", chunk => {
        row.encodedBodyBytes += chunk.length;
        if (row.encodedBodyBytes > limit) { finish("body-limit"); request.destroy(); } else chunks.push(chunk);
      });
      incoming.on("end", () => finish(null));
      incoming.on("error", () => finish("response-failed"));
    });
    request.on("socket", socket => {
      if (!socket.connecting) return;
      socket.once("lookup", () => { row.dnsEndMs = performance.now() - started; });
      socket.once("connect", () => { row.tcpEndMs = performance.now() - started; });
      socket.once("secureConnect", () => { row.tlsEndMs = performance.now() - started; });
    });
    request.on("error", () => finish("request-failed"));
    timer = setTimeout(() => { finish("timeout"); request.destroy(); }, 15000);
  }).then(({ row: result, body }) => {
    if (!body) return { row: result, decoded: null };
    try {
      const encoding = result.headers?.["content-encoding"];
      const decoded = encoding === "gzip" ? gunzipSync(body, { maxOutputLength: limit }) : encoding === "br" ? brotliDecompressSync(body, { maxOutputLength: limit }) : !encoding || encoding === "identity" ? body : null;
      if (!decoded) throw Error();
      result.decodedBodyBytes = decoded.length; result.decodedSha256 = digest(decoded);
      return { row: result, decoded };
    } catch { result.failure = "decode-failed"; return { row: result, decoded: null }; }
  });
}

async function inspectHttp2(origin) {
  if (origin.protocol !== "https:") return { observed: false, reason: "loopback-http-fixture" };
  return new Promise(resolve => {
    let done = false, session;
    const finish = result => { if (done) return; done = true; clearTimeout(timer); session?.destroy(); resolve(result); };
    const timer = setTimeout(() => finish({ observed: false, reason: "timeout" }), 10000);
    session = http2.connect(origin.origin);
    session.on("error", () => finish({ observed: false, reason: "not-negotiated-or-unavailable" }));
    session.on("connect", () => {
      try {
        const tlsVersion = session.socket.getProtocol();
        const alpn = session.alpnProtocol;
        const stream = session.request({ ":path": "/", ":method": "HEAD" });
        stream.on("response", headers => finish({ observed: true, alpn, tlsVersion, status: Number(headers[":status"]), headers: safeHeaders(headers) }));
        stream.on("error", () => finish({ observed: false, reason: "request-failed" }));
        stream.end();
      } catch { finish({ observed: false, reason: "not-negotiated-or-unavailable" }); }
    });
  });
}

export async function probePublicIngress({ origin = "https://ai-data-competitions.cn", samples = 5 } = {}) {
  const url = new URL(origin);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname))) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash || !Number.isInteger(samples) || samples < 1 || samples > 5) throw Error("Use a credential-free HTTPS origin and 1–5 sequential samples.");
  const agent = url.protocol === "https:" ? new https.Agent({ keepAlive: true, maxSockets: 1 }) : new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const first = await readPublic(url, "identity", agent);
    const targets = [{ category: "html", path: "/" }];
    const html = first.row.status === 200 && first.decoded ? first.decoded.toString("utf8") : "";
    const candidates = [...html.matchAll(/["'](\/_next\/static\/[^"'?#\s<>]+\.(js|css|woff2))["']/g)];
    for (const [extension, category] of [["js", "fingerprinted-js-candidate"], ["css", "fingerprinted-css-candidate"], ["woff2", "font-candidate"]]) {
      const match = candidates.find(item => item[2] === extension && item[1].length <= 512 && new URL(item[1], url).pathname.startsWith("/_next/static/"));
      if (match) targets.push({ category, path: new URL(match[1], url).pathname });
    }
    const rows = [{ category: "html", sample: "discovery", ...first.row }];
    for (const target of targets) for (const encoding of ["identity", "gzip, br"]) for (let sample = 0; sample < samples; sample++) {
      const result = await readPublic(new URL(target.path, url), encoding, agent);
      rows.push({ category: target.category, sample, ...result.row });
    }
    const errorProbe = await readPublic(new URL("/_next/static/ingress-audit-missing.css", url), "identity", agent);
    rows.push({ category: "error-probe", sample: 0, ...errorProbe.row });
    return { collectedAtUtc: new Date().toISOString(), toolSha256: digest(fs.readFileSync(fileURLToPath(import.meta.url))), origin: url.origin, samplesPerVariant: samples, client: process.version,
      scope: "Sequential public HTTP observations, no authentication, redirect following, production pressure or configuration changes; candidate filenames do not prove content-addressing.",
      http2: await inspectHttp2(url), targets, rows,
      unverified: ["active Nginx/OpenSSL build and modules", "ingress-to-Web reuse", "buffering/temp files", "add_header inheritance", "running SHA/cgroup/CPU/RSS/PSI", "browser/CWV", "authorization-qualified image caching"] };
  } finally { agent.destroy(); }
}

export function summarizeNginx(configuration, versionOutput) {
  const directives = [], headers = [], files = [];
  let source = "selected-config", line = 0;
  const allowed = /^(sendfile|http2|gzip|gzip_vary|gzip_types|gzip_static|brotli|brotli_types|brotli_static|proxy_buffering|proxy_request_buffering|proxy_buffers|proxy_buffer_size|proxy_http_version|keepalive|keepalive_timeout|proxy_cache|proxy_cache_key|add_header_inherit)\s+([^;]+);/;
  for (const raw of configuration.split(/\r?\n/)) {
    const marker = /^# configuration file (.+):$/.exec(raw);
    if (marker) { source = path.basename(marker[1]); line = 0; files.push(source); continue; }
    line++;
    const text = raw.trim();
    const header = /^add_header\s+([A-Za-z0-9-]+)\s+/.exec(text);
    if (header) headers.push({ source, line, name: header[1], always: /\balways\s*;\s*$/.test(text) });
    const directive = allowed.exec(text);
    if (directive) {
      const name = directive[1], rawValue = directive[2];
      const value = ["proxy_cache", "proxy_cache_key"].includes(name) ? rawValue === "off" ? "off" : "configured-value-redacted" : /^[a-zA-Z0-9+/. _-]+$/.test(rawValue) ? rawValue : "redacted";
      directives.push({ source, line, name, value });
    }
  }
  return { nginxVersion: /(?:nginx|openresty|Tengine)\/[0-9.]+/.exec(versionOutput)?.[0] ?? null,
    builtOpenSSL: /built with OpenSSL ([0-9.a-z]+)/i.exec(versionOutput)?.[1] ?? null,
    runningOpenSSL: /running with OpenSSL ([0-9.a-z]+)/i.exec(versionOutput)?.[1] ?? null,
    moduleFlags: [...new Set(versionOutput.match(/--with-(?:http|stream|mail)[a-z0-9_-]*/g) ?? [])],
    configurationSha256: digest(configuration), files, directives, headerDeclarations: headers,
    interpretation: "Source inventory, not effective include/context inheritance analysis or proof of the running master configuration. Raw configuration, header values, secrets and proxy credentials are omitted." };
}

export function collectLocalNginx() {
  if (process.platform !== "linux") return { observed: false, reason: "run-on-target-linux" };
  try {
    const run = args => {
      const result = spawnSync("nginx", args, { encoding: "utf8", timeout: 10000, maxBuffer: 4 * limit, stdio: ["ignore", "pipe", "pipe"] });
      if (result.error || result.status !== 0) throw new Error("nginx inspection unavailable");
      return (result.stdout ?? "") + (result.stderr ?? "");
    };
    const version = run(["-V"]), configuration = run(["-T"]);
    return { observed: true, collectedAtUtc: new Date().toISOString(), ...summarizeNginx(configuration, version),
      activeMasterBinding: "not verified; operator must match binary/configuration to the active service", note: "nginx-V/-T inspect/test configuration; no edit, reload or resource-limit change is performed" };
  } catch { return { observed: false, reason: "configuration-unavailable-or-permission-denied" }; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2), modes = args.filter(arg => arg === "--local" || arg === "--public");
    if (modes.length !== 1) throw Error("Choose --public or --local");
    const local = modes[0] === "--local", options = new Map();
    for (let i = 0; i < args.length; i++) {
      if (args[i] === modes[0]) continue;
      const allowed = local ? ["--output"] : ["--origin", "--samples", "--output"];
      if (!allowed.includes(args[i]) || options.has(args[i]) || !args[i + 1] || args[i + 1].startsWith("--")) throw Error("Invalid option");
      options.set(args[i], args[++i]);
    }
    const option = (key, fallback) => options.get(key) ?? fallback;
    const report = local ? collectLocalNginx() : await probePublicIngress({ origin: option("--origin", "https://ai-data-competitions.cn"), samples: Number(option("--samples", "5")) });
    const output = path.resolve(option("--output", ".verification/ingress-audit.json"));
    fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
    console.log(JSON.stringify({ output, observed: report.observed ?? true, samples: report.rows?.length }));
  } catch { console.error("Ingress audit failed; use explicit public/local mode, bounded samples and an accessible output path."); process.exitCode = 1; }
}
