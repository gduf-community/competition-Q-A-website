import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const script = fileURLToPath(import.meta.url), args = process.argv.slice(2), bytes = 20 * 1024 * 1024;
const digest = value => createHash("sha256").update(value).digest("hex");
const git = (cwd, ...parameters) => execFileSync("git", parameters, { cwd, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
const environment = Object.fromEntries(["PATH", "SystemRoot", "ComSpec", "TEMP", "TMP", "USERPROFILE"].filter(key => process.env[key]).map(key => [key, process.env[key]]));

async function worker() {
  const [directory, endpoint, rawConcurrency] = args.slice(1), concurrency = Number(rawConcurrency), url = new URL(endpoint);
  if (!path.isAbsolute(directory) || ![2, 4, 8].includes(concurrency) || url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw Error("Invalid worker configuration");
  Object.assign(process.env, { S3_PROVIDER: "s3", S3_ENDPOINT: url.origin, S3_REGION: "us-east-1", S3_BUCKET: "synthetic", S3_ACCESS_KEY_ID: "synthetic", S3_SECRET_ACCESS_KEY: "synthetic", AWS_MAX_ATTEMPTS: "1" });
  const imported = await import(pathToFileURL(path.join(directory, "src/lib/storage/s3-storage.ts")));
  const { getS3Client, readS3FileWithMetadata } = imported.default ?? imported;
  const { NextResponse } = createRequire(path.join(directory, "package.json"))("next/server");
  const route = fs.readFileSync(path.join(directory, "src/app/api/portal/assets/route.ts"), "utf8");
  const bounded = route.includes("new Uint8Array(file.buffer, file.byteOffset, file.byteLength)");
  if (!bounded && !route.includes("new Uint8Array(file)")) throw Error("Unrecognized response construction");
  getS3Client(); global.gc();
  const before = process.memoryUsage(), peak = { ...before }, cpu = process.cpuUsage(), started = performance.now();
  const sample = () => { const current = process.memoryUsage(); for (const key of Object.keys(peak)) peak[key] = Math.max(peak[key], current[key]); };
  const timer = setInterval(sample, 5), requests = [];
  try {
    const responses = await Promise.all(Array.from({ length: concurrency }, async () => {
      const start = performance.now();
      const { file, metadata } = await readS3FileWithMetadata("uploads/public/award/profile/image.png", undefined, bytes);
      assert.equal(file.length, bytes); assert.equal(metadata.sizeBytes, bytes); sample();
      // Mirror only the exact source response expression; this does not execute route authorization/SQL or HTTP delivery.
      const response = new NextResponse(bounded ? new Uint8Array(file.buffer, file.byteOffset, file.byteLength) : new Uint8Array(file));
      sample(); requests.push({ ms: performance.now() - start, bytes: file.length });
      return response;
    }));
    await delay(50); sample();
    for (const response of responses) {
      const reader = response.body.getReader(); let received = 0;
      for (;;) { const part = await reader.read(); if (part.done) break; received += part.value.byteLength; }
      assert.equal(received, bytes);
    }
    const completedMs = performance.now() - started, cpuUsed = process.cpuUsage(cpu);
    clearInterval(timer); getS3Client().destroy(); global.gc(); sample();
    return { concurrency, bytesPerObject: bytes, responseExpression: bounded ? "effective Buffer view" : "copied Uint8Array", before, peak, afterGc: process.memoryUsage(), cpuUsed, completedMs, lifetimeMaxRssKiB: process.resourceUsage().maxRSS, requests };
  } finally { clearInterval(timer); getS3Client().destroy(); }
}

async function main() {
  const options = new Map();
  for (let i = 0; i < args.length; i += 2) {
    if (!["--baseline-directory", "--candidate-directory", "--output"].includes(args[i]) || options.has(args[i]) || !args[i + 1]) throw Error("Invalid profile option");
    options.set(args[i], args[i + 1]);
  }
  const sources = ["baseline", "candidate"].map(label => {
    const directory = options.get(`--${label}-directory`);
    if (!directory || !path.isAbsolute(directory) || git(directory, "status", "--porcelain")) throw Error("Use two explicit clean absolute checkouts");
    const version = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
    return { label, directory, revision: git(directory, "rev-parse", "HEAD"), next: version.dependencies.next,
      bodyReaderSha256: digest(fs.readFileSync(path.join(directory, "src/lib/storage/s3-storage.ts"))), routeSha256: digest(fs.readFileSync(path.join(directory, "src/app/api/portal/assets/route.ts"))) };
  });
  const output = path.resolve(options.get("--output") ?? ".verification/asset-read-profile.json");
  if (fs.existsSync(output)) throw Error("Use a fresh output file");
  const chunk = Buffer.alloc(64 * 1024, 7); let objectRequests = 0, sentBytes = 0;
  const server = createServer(async (_request, response) => {
    objectRequests++; response.writeHead(200, { "content-type": "image/png", "content-length": bytes, etag: '"synthetic"', "last-modified": new Date(0).toUTCString() });
    for (let sent = 0; sent < bytes && !response.destroyed; sent += chunk.length) { response.write(chunk); sentBytes += chunk.length; await delay(2); }
    response.end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const report = { collectedAtUtc: new Date().toISOString(), node: process.version, platform: process.platform, toolSha256: digest(fs.readFileSync(script)),
    sources: sources.map(({ label, revision, next, bodyReaderSha256, routeSha256 }) => ({ label, revision, next, bodyReaderSha256, routeSha256 })), fixture: { bytesPerObject: bytes, chunkBytes: chunk.length, chunkIntervalMs: 2, repetitions: 5, concurrency: [2, 4, 8], order: "alternating baseline/candidate in fresh processes" },
    scope: "Real source S3 reader over a separate loopback HTTP fixture, plus the source-derived NextResponse expression. Fresh processes, forced GC only before/after; five repeats are not stable P95/P99. No API authorization/SQL, full HTTP delivery, real OSS, browser, cgroup, PSI or production limit claim.", results: [] };
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const save = () => fs.writeFileSync(output, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  try {
    for (const concurrency of [2, 4, 8]) for (let repeat = 0; repeat < 5; repeat++) for (const source of repeat % 2 ? [...sources].reverse() : sources) {
      const result = await new Promise(resolve => {
        const child = spawn(process.execPath, ["--expose-gc", "--max-old-space-size=512", "--import", "tsx", script, "--worker", source.directory, `http://127.0.0.1:${server.address().port}`, String(concurrency)], { cwd: source.directory, env: environment, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "", stderr = "";
        child.stdout.on("data", chunk => { stdout += chunk; if (stdout.length > 128 * 1024) child.kill(); });
        child.stderr.on("data", chunk => { stderr += chunk; if (stderr.length > 128 * 1024) child.kill(); });
        const timer = setTimeout(() => child.kill(), 120000);
        child.once("error", () => { clearTimeout(timer); resolve({ failure: "worker-start-failed" }); });
        child.once("exit", code => { clearTimeout(timer); try { resolve(code === 0 ? JSON.parse(stdout) : { failure: "worker-failed" }); } catch { resolve({ failure: "invalid-worker-output" }); } });
      });
      report.results.push({ label: source.label, concurrency, repeat, ...result }); save();
      if (result.failure) throw Error("Profile worker failed; partial report retained");
      console.log(JSON.stringify({ label: source.label, concurrency, repeat, peakRss: result.peak.rss, completedMs: result.completedMs }));
    }
  } finally { report.fixture.objectRequests = objectRequests; report.fixture.sentBytes = sentBytes; save(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

try { if (args[0] === "--http") await httpMain(); else if (args[0] === "--worker") console.log(JSON.stringify(await worker())); else await main(); }
catch { console.error("Asset profile failed; require known options, clean absolute checkouts and finite loopback fixtures. Partial output, if any, is retained."); process.exitCode = 1; }

// Full production HTTP path; the original component-only mode remains separate.
async function httpMain() {
  const root = path.resolve(path.dirname(script), ".."), options = new Map();
  const allowed = ["--baseline-runtime", "--candidate-runtime", "--web-runtime", "--output", "--port", "--repetitions", "--mode", "--concurrency"];
  for (let i = 1; i < args.length; i += 2) {
    if (!allowed.includes(args[i]) || options.has(args[i]) || !args[i + 1]) throw Error("Invalid HTTP profile option");
    options.set(args[i], args[i + 1]);
  }
  const raw = process.env.TEST_DATABASE_URL;
  if (!raw) throw Error("Explicit loopback test database required");
  const db = new URL(raw), port = Number(options.get("--port") ?? 55464), repeats = Number(options.get("--repetitions") ?? 5);
  const mode = options.get("--mode") ?? "both", concurrency = options.has("--concurrency") ? [Number(options.get("--concurrency"))] : [2, 4, 8];
  if (!["postgres:", "postgresql:"].includes(db.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(db.hostname) || !/^\/[a-z0-9_]+_test$/.test(db.pathname) || db.search || db.hash ||
      !Number.isInteger(port) || port < 1024 || port > 65000 || !Number.isInteger(repeats) || repeats < 1 || repeats > 5 || !["normal", "slow", "both"].includes(mode) || concurrency.some(n => ![2, 4, 8].includes(n))) throw Error("Invalid bounded HTTP profile configuration");
  function runtime(option, unit) {
    const directory = options.get(option);
    if (!directory || !path.isAbsolute(directory)) throw Error("Explicit absolute frozen runtimes required");
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, "runtime-manifest.json"), "utf8"));
    if (manifest.unit !== unit || manifest.repository !== "gduf-community/" + (unit === "api" ? "competition-Q-A-website" : "ai-data-competitions-ui") || !/^[a-f0-9]{40}$/.test(manifest.sha) || manifest.server !== (unit === "api" ? "build/api/server.js" : "server.js") ||
        digest(fs.readFileSync(path.join(directory, "runtime.tar.gz"))) !== manifest.payloadSha256 || !fs.existsSync(path.join(directory, manifest.server))) throw Error("Frozen runtime identity differs");
    return { directory, manifest };
  }
  const sources = ["baseline", "candidate"].map(label => ({ label, ...runtime(`--${label}-runtime`, "api") })), web = runtime("--web-runtime", "web");
  const output = options.get("--output");
  if (!output || !path.isAbsolute(output) || fs.existsSync(output)) throw Error("Fresh absolute output required");
  const require = createRequire(path.join(root, "package.json")), { Pool } = require("pg"), { randomUUID } = await import("node:crypto"), { request: httpRequest } = await import("node:http");
  const databaseName = `asset_http_${randomUUID().replaceAll("-", "")}_test`, setup = new Pool({ connectionString: raw });
  db.pathname = "/" + databaseName;
  const pool = new Pool({ connectionString: db.toString() }), competition = "00000000-0000-4000-8000-000000000157", user = "00000000-0000-4000-8000-000000000158";
  const image = Buffer.alloc(bytes), png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=", "base64");
  png.copy(image); const expected = digest(image);
  let objectRequests = 0, objectHeads = 0, objectBytes = 0, activeObjects = 0, maxActiveObjects = 0, created = false, server;
  const report = { collectedAtUtc: new Date().toISOString(), node: process.version, platform: process.platform, toolSha256: digest(fs.readFileSync(script)),
    sources: sources.map(({ label, manifest }) => ({ label, manifest })), web: web.manifest,
    fixture: { awards: 1000, competitions: 1, bytesPerObject: bytes, pngBody: "1x1 PNG followed by zero padding to exactly 20 MiB; source-byte stress fixture, not representative image decode", bodySha256: expected, sourceChunkBytes: 65536, sourceChunkIntervalMs: 2, slowReadPauseMs: 8, concurrency, repeats, mode, poolMax: 10, sampleIntervalMs: 20, order: "alternate baseline/candidate per repeat; fresh API and Web processes per case" },
    scope: "Frozen production API through frozen Web BFF, real PostgreSQL pre/post eligibility, real S3 SDK to loopback object HTTP fixture and slow consuming HTTP clients. No nginx, real OSS, cgroup, PSI, production budget or stable tails claim. Source-byte cap is not a process-wide in-flight limit. Synthetic IP uses the existing 120/minute in-memory fallback in each fresh process; distributed shared-IP evidence is separate.", results: [] };
  fs.mkdirSync(output, { recursive: true });
  const save = () => fs.writeFileSync(path.join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  async function bodyRequest(url, slow) {
    const started = performance.now(), row = { status: null, headersMs: null, bytes: 0, contentVerified: false, failure: null };
    await new Promise(resolve => {
      let response, settled = false;
      const hash = createHash("sha256"), finish = failure => { if (settled) return; settled = true; clearTimeout(timer); row.failure = failure; row.totalMs = performance.now() - started; resolve(); };
      const request = httpRequest(url, { headers: { "x-real-ip": "127.0.0.1" } }, result => {
        response = result; row.status = result.statusCode; row.headersMs = performance.now() - started;
        row.serverTiming = result.headers["server-timing"] ?? null;
        result.on("data", chunk => { row.bytes += chunk.length; hash.update(chunk); if (row.bytes > bytes) { result.destroy(); finish("body-limit"); } else if (slow) { result.pause(); setTimeout(() => { if (!result.destroyed) result.resume(); }, 8); } });
        result.on("end", () => { row.contentVerified = row.bytes === bytes && hash.digest("hex") === expected; finish(row.status === 200 && row.contentVerified ? null : "unexpected-response"); });
        result.on("error", () => finish("response-failed"));
        result.on("aborted", () => finish("response-aborted"));
      });
      const timer = setTimeout(() => { response?.destroy(); request.destroy(); finish("deadline"); }, 30000);
      request.on("error", () => finish("request-failed")); request.end();
    });
    return row;
  }
  try {
    await setup.query(`CREATE DATABASE "${databaseName}"`); created = true;
    report.setupStage = "migrations";
    for (const file of fs.readdirSync(path.join(root, "src/lib/db/migrations")).filter(f => f.endsWith(".sql")).sort()) await pool.query(fs.readFileSync(path.join(root, "src/lib/db/migrations", file), "utf8"));
    report.setupStage = "user"; await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,\'synthetic\',\'asset-http@example.invalid\')', [user]);
    report.setupStage = "competition"; await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status,competition_year) VALUES($1::uuid,$1::text,'synthetic','synthetic','synthetic','synthetic','registration_open',2026)", [competition]);
    report.setupStage = "awards"; await pool.query("INSERT INTO award_certificate(id,user_id,competition_id,competition_title,image_url,status,award_year) SELECT md5('asset-http-'||n)::uuid,$1::uuid,$2::text,'synthetic','uploads/public/award/'||$2::text||'/fixture-'||n||'.png','approved',2026 FROM generate_series(1,1000)n", [user, competition]);
    await pool.query("ANALYZE award_certificate");
    server = createServer(async (incoming, response) => {
      if (!new RegExp(`^/synthetic/uploads/public/award/${competition}/fixture-[1-8]\\.png$`).test(new URL(incoming.url ?? "/", "http://127.0.0.1").pathname) || !["GET", "HEAD"].includes(incoming.method)) { response.writeHead(404).end(); return; }
      response.writeHead(200, { "content-type": "image/png", "content-length": bytes, etag: '"synthetic-http-object"', "last-modified": new Date(0).toUTCString() });
      if (incoming.method === "HEAD") { objectHeads++; response.end(); return; }
      objectRequests++; activeObjects++; maxActiveObjects = Math.max(maxActiveObjects, activeObjects);
      try {
        for (let offset = 0; offset < bytes && !response.destroyed; offset += 65536) {
          const chunk = image.subarray(offset, offset + 65536); objectBytes += chunk.length;
          if (!response.write(chunk)) await new Promise(resolve => { const done = () => { response.off("drain", done); response.off("close", done); resolve(); }; response.once("drain", done); response.once("close", done); });
          await delay(2);
        }
        response.end();
      } finally { activeObjects--; }
    });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const objectOrigin = `http://127.0.0.1:${server.address().port}`, apiOrigin = `http://127.0.0.1:${port}`, webOrigin = `http://127.0.0.1:${port + 1}`;
    for (const slow of mode === "both" ? [false, true] : [mode === "slow"]) for (const count of concurrency) for (let repeat = 0; repeat < repeats; repeat++) for (const source of repeat % 2 ? [...sources].reverse() : sources) {
      const label = `${slow ? "slow" : "normal"}-c${count}-r${repeat}-${source.label}`, directory = path.join(output, label), children = [], logs = [];
      fs.mkdirSync(directory); maxActiveObjects = 0;
      const caseObjects = { gets: objectRequests, heads: objectHeads, bytes: objectBytes };
      const launch = (role, runtime, env) => {
        const child = spawn(process.execPath, ["--import", pathToFileURL(path.join(root, "scripts/performance-sampler.mjs")).href, path.join(runtime.directory, runtime.manifest.server)], {
          cwd: runtime.directory, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...environment, ...env, NODE_ENV: "production", HOSTNAME: "127.0.0.1", NEXT_TELEMETRY_DISABLED: "1", PERF_SAMPLE_DIR: directory, PERF_ROLE: role, PERF_SAMPLE_INTERVAL_MS: "20" },
        });
        children.push(child); for (const stream of [child.stdout, child.stderr]) stream.on("data", data => { logs.push({ role, text: String(data) }); if (logs.length > 1000) logs.shift(); });
      };
      const row = { label: source.label, concurrency: count, slow, repeat, requests: [] }; report.results.push(row); save();
      try {
        launch("api", source, { PORT: String(port), DATABASE_URL: db.toString(), PG_SSL: "false", PG_POOL_MAX: "10", AUTH_SECRET: "asset-http-synthetic-secret-32-characters", API_SERVICE_TOKEN: "c".repeat(64), AUTH_URL: webOrigin, NEXT_PUBLIC_APP_URL: webOrigin, WEB_TRUSTED_ORIGIN: webOrigin, MVP_ALLOW_ENV_SESSION_FALLBACK: "false", UPLOAD_STORAGE_DRIVER: "s3", UPLOAD_MAX_FILE_MB: "20", S3_PROVIDER: "s3", S3_ENDPOINT: objectOrigin, S3_REGION: "us-east-1", S3_BUCKET: "synthetic", S3_ACCESS_KEY_ID: "synthetic", S3_SECRET_ACCESS_KEY: "synthetic", AWS_MAX_ATTEMPTS: "1", UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: "" });
        launch("web", web, { PORT: String(port + 1), API_ORIGIN: apiOrigin, API_SERVICE_TOKEN: "c".repeat(64), WEB_RELEASE_MODE: "public", WEB_TRUSTED_ORIGIN: webOrigin, WEB_CLIENT_IP_HEADER: "x-real-ip" });
        for (let attempt = 0; ; attempt++) {
          if (children.some(child => child.exitCode !== null) || attempt >= 100) throw Error("Production runtime startup failed");
          try { const a = await fetch(apiOrigin + "/api/health"), w = await fetch(webOrigin + "/team", { headers: { "x-real-ip": "127.0.0.1" } }); await a.arrayBuffer(); await w.arrayBuffer(); if (a.ok && w.ok) break; } catch { /* bounded startup */ }
          await delay(100);
        }
        const detailId = createHash("md5").update("asset-http-1").digest("hex").replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");
        const detail = await fetch(apiOrigin + "/api/awards/" + detailId, { headers: { authorization: "Bearer " + "c".repeat(64), "x-forwarded-host": new URL(webOrigin).host, "x-forwarded-proto": "http", "x-forwarded-for": "127.0.0.1" }, signal: AbortSignal.timeout(15000) });
        if (!detail.ok) throw Error("Synthetic detail unavailable");
        const asset = (await detail.json()).award.imageUrl, url = new URL(asset, webOrigin);
        if (url.origin !== webOrigin || url.pathname !== "/api/portal/assets") throw Error("Unexpected synthetic asset");
        await delay(80); row.startedAt = new Date().toISOString();
        row.requests = await Promise.all(Array.from({ length: count }, () => bodyRequest(url, slow)));
        row.completedAt = new Date().toISOString(); await delay(80);
        row.objects = { gets: objectRequests - caseObjects.gets, heads: objectHeads - caseObjects.heads, sentBytes: objectBytes - caseObjects.bytes, maxActive: maxActiveObjects };
        row.metrics = {};
        for (const role of ["api", "web"]) {
          const name = fs.readdirSync(directory).find(name => name.startsWith(role + "-") && name.endsWith(".jsonl"));
          const samples = fs.readFileSync(path.join(directory, name), "utf8").trim().split("\n").map(JSON.parse);
          const start = samples.filter(sample => sample.at <= row.startedAt).at(-1), end = samples.at(-1), during = samples.filter(sample => sample.at >= row.startedAt && sample.at <= row.completedAt);
          if (!start || !during.length || role === "api" && end.counters.queries === 0) throw Error("Runtime instrumentation missing");
          const peak = Object.fromEntries(Object.keys(start.memory).map(key => [key, Math.max(start.memory[key], ...during.map(sample => sample.memory[key]))]));
          row.metrics[role] = { before: start.memory, peak, after: end.memory, samples: during.length, cpuMicros: { user: end.cpuMicros.user - start.cpuMicros.user, system: end.cpuMicros.system - start.cpuMicros.system }, counters: Object.fromEntries(["queries", "rows", "rowBytes", "queryFailures"].map(key => [key, end.counters[key] - start.counters[key]])) };
        }
        if (row.requests.some(request => request.failure) || row.objects.gets !== count) throw Error("HTTP resource case failed");
        console.log(JSON.stringify({ label, apiPeakRss: row.metrics.api.peak.rss, webPeakRss: row.metrics.web.peak.rss, sourceGets: row.objects.gets }));
      } catch (error) { row.failure = error.message; save(); throw error; }
      finally {
        for (const child of children) if (child.exitCode === null && child.signalCode === null) { const stopped = new Promise(resolve => child.once("exit", resolve)); child.kill(); await Promise.race([stopped, delay(5000).then(() => { throw Error("Profile child did not stop"); })]); }
        fs.writeFileSync(path.join(directory, "runtime-logs.json"), JSON.stringify(logs)); save();
      }
    }
  } catch (error) {
    report.failure = { phase: report.setupStage ?? "setup", code: /^[A-Z0-9_]{3,40}$/.test(error.code ?? "") ? error.code : null, name: error.name }; throw error;
  } finally {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await pool.end(); if (created) await setup.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`); await setup.end();
    report.finishedAtUtc = new Date().toISOString(); save();
  }
}
