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

try { if (args[0] === "--worker") console.log(JSON.stringify(await worker())); else await main(); }
catch { console.error("Asset profile failed; require known options, clean absolute checkouts and finite loopback fixtures. Partial output, if any, is retained."); process.exitCode = 1; }
