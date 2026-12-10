import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDiagnosticOptions, readSafeTimings, runDiagnostics } from "../../scripts/public-read-diagnostics.mjs";

import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const args = ["--api-origin", "http://127.0.0.1:3001", "--web-origin", "http://127.0.0.1:3000", "--web-sha", "a".repeat(40)];

test("public read browser verification rejects remote or unbounded configuration before creating evidence or services", async () => {
  const temporary = await mkdtemp(path.join(tmpdir(), "public-browser-preflight-"));
  const output = path.join(temporary, "must-not-exist");
  try {
    const values = { TEST_DATABASE_URL: "postgresql://postgres@127.0.0.1/disposable_test", TEST_WEB_DIRECTORY: path.join(temporary, "web"), TEST_BROWSER_EXECUTABLE: process.execPath, PUBLIC_READ_OUTPUT: output };
    for (const overrides of [
      { TEST_DATABASE_URL: "" }, { TEST_DATABASE_URL: "postgresql://synthetic-sensitive-uri@remote.example.invalid/disposable_test" },
      { TEST_WEB_DIRECTORY: "relative-web" }, { TEST_HTTP_PORT: "0" }, { PUBLIC_READ_RATE_PROBE: "unbounded" }, { PUBLIC_READ_OUTPUT: "relative-output" },
      { PUBLIC_READ_FAULT_MODE: "unknown" }, { PUBLIC_READ_FAULT_MODE: "" }, { PUBLIC_READ_FAULT_MODE: "gate503", TEST_PUBLIC_READ_API_RUNTIME: "relative" }, { PUBLIC_READ_FAULT_MODE: "gate503", PUBLIC_READ_AWARD_COUNT: "10", TEST_PUBLIC_READ_API_RUNTIME: process.cwd() }, { TEST_PUBLIC_READ_API_RUNTIME: process.cwd() }, { PUBLIC_READ_AWARD_COUNT: "7" }, { PUBLIC_READ_AWARD_COUNT: "1000", PUBLIC_READ_DISTRIBUTION: "unbounded" }, { PUBLIC_READ_REPEATS: "0" }, { PUBLIC_READ_REPEATS: "6" }, { PUBLIC_READ_AWARD_COUNT: "10", PUBLIC_READ_RATE_PROBE: "true" },
    ]) {
      const child = spawnSync(process.execPath, ["scripts/verify-public-read-browser.mjs"], { windowsHide: true, encoding: "utf8", timeout: 5000, maxBuffer: 1024 * 1024, env: { ...process.env, ...values, ...overrides } });
      assert.notEqual(child.status, 0); assert.match(child.stderr, /Require explicit loopback/);
      assert.doesNotMatch(child.stderr, /synthetic-sensitive-uri/);
      await assert.rejects(stat(output), { code: "ENOENT" });
    }
  } finally {
    assert.equal(path.dirname(temporary), path.resolve(tmpdir())); assert.ok(path.basename(temporary).startsWith("public-browser-preflight-"));
    await rm(temporary, { recursive: true, force: true });
  }
});

test("performance preload records finite CPU counters without persisting inherited private values", async () => {
  const output = await mkdtemp(path.join(tmpdir(), "public-read-cpu-"));
  try {
    const child = spawnSync(process.execPath, ["--import", new URL("../../scripts/performance-sampler.mjs", import.meta.url).href, "--input-type=module", "-e", "const end=performance.now()+50; while(performance.now()<end){}"], {
      windowsHide: true, encoding: "utf8", timeout: 5000, maxBuffer: 1024 * 1024,
      env: { ...process.env, PERF_SAMPLE_DIR: output, PERF_ROLE: "cpu", DIAGNOSTIC_PRIVATE_VALUE: "synthetic-sensitive-value" },
    });
    assert.equal(child.status, 0, child.stderr);
    const [name] = await readdir(output); assert.match(name, /^cpu-\d+\.jsonl$/);
    const text = await readFile(path.join(output, name), "utf8"), rows = text.trim().split("\n").map(row => JSON.parse(row));
    assert.equal(rows[0].phase, "start"); assert.equal(rows.at(-1).phase, "exit");
    for (const row of rows) for (const field of ["user", "system"]) assert.ok(Number.isFinite(row.cpuMicros[field]) && row.cpuMicros[field] >= 0);
    assert.ok(rows.at(-1).cpuMicros.user >= rows[0].cpuMicros.user);
    assert.doesNotMatch(text, /synthetic-sensitive|DIAGNOSTIC_PRIVATE_VALUE|Bearer/);
  } finally {
    assert.equal(path.dirname(output), path.resolve(tmpdir())); assert.ok(path.basename(output).startsWith("public-read-cpu-"));
    await rm(output, { recursive: true, force: true });
  }
});
test("public-read sampler rejects remote targets, credential URLs and unbounded work", () => {
  assert.equal(parseDiagnosticOptions(args).samples, 20);
  for (const origin of ["https://example.com", "http://localhost", "http://127.0.0.1.example.com", "http://user:pass@127.0.0.1", "http://127.0.0.1/api", "http://127.0.0.1?token=secret"]) {
    assert.throws(() => parseDiagnosticOptions([...args, "--api-origin", origin]));
    assert.throws(() => parseDiagnosticOptions([...args, "--web-origin", origin]));
  }
  for (const option of [["samples", "0"], ["samples", "101"], ["concurrency", "21"], ["timeout-ms", "Infinity"], ["web-sha", "main"], ["unknown", "x"]]) {
    assert.throws(() => parseDiagnosticOptions([...args, "--" + option[0], option[1]]));
  }
});
test("public-read sampler persists only finite allowlisted timing fields", () => {
  assert.deepEqual(readSafeTimings('query;dur=2.5, secret;dur=3, api;dur=10.0, storage;dur=NaN, data;dur=-1, assets;dur=1;desc="private"'), { query: 2.5, api: 10 });
});

test("public-read sampler retains HTTP failures and redirects without persisting credentials or bodies", async t => {
  const output = await mkdtemp(path.join(tmpdir(), "public-read-diagnostic-"));
  const token = process.env.API_SERVICE_TOKEN;
  process.env.API_SERVICE_TOKEN = "d".repeat(64);
  t.mock.method(console, "log", () => {});
  let requests = 0;
  const server = createServer((request, response) => {
    requests++;
    assert.equal(request.headers.authorization, "Bearer " + "d".repeat(64));
    response.writeHead(request.url === "/api/me/session" ? 503 : 302, {
      location: "http://127.0.0.1:1/must-not-follow",
      "Server-Timing": "api;dur=1, query;dur=0.5, secret;dur=2",
      "X-Request-Id": "11111111-1111-4111-8111-111111111111",
    });
    response.end("sensitive-body");
  });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const options = parseDiagnosticOptions([...args, "--api-origin", `http://127.0.0.1:${address.port}`, "--samples", "5", "--output", output]);
    const result = await runDiagnostics(options);
    assert.equal(requests, 25);
    assert.equal(result.rows.length, 25);
    assert.ok(result.rows.every(row => row.status === 302 || row.status === 503));
    assert.ok(result.rows.every(row => row.totalMs >= row.headersMs && row.bodyBytes === 14));
    assert.equal(result.summary.at(-1).serverOrTransportFailures, 5);
    assert.ok(result.summary.every(row => row.non2xx === 5));
    assert.ok(result.summary.every(row => row.empiricalP95Ms === null && row.empiricalP99Ms === null));
    assert.ok(result.rows.every(row => Object.keys(row.serverTiming).join(",") === "api,query"));
    assert.doesNotMatch(await readFile(path.join(output, "samples.json"), "utf8"), /sensitive-body|Bearer|dddddddd|must-not-follow/);
  } finally {
    if (token === undefined) delete process.env.API_SERVICE_TOKEN; else process.env.API_SERVICE_TOKEN = token;
    await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(output), path.resolve(tmpdir()));
    assert.ok(path.basename(output).startsWith("public-read-diagnostic-"));
    await rm(output, { recursive: true, force: true });
  }
});

test("asset HTTP profiling rejects remote databases and unbounded configuration before side effects", async () => {
  const temporary = await mkdtemp(path.join(tmpdir(), "asset-http-preflight-")), output = path.join(temporary, "evidence");
  try {
    const base = ["scripts/asset-read-performance.mjs", "--http", "--baseline-runtime", path.join(temporary, "before"), "--candidate-runtime", path.join(temporary, "after"), "--web-runtime", path.join(temporary, "web"), "--output", output];
    for (const [database, extra] of [
      ["", []], ["postgresql://synthetic-sensitive-value@remote.example.invalid/test_test", []],
      ["postgresql://postgres@127.0.0.1/test_test", ["--concurrency", "20"]],
      ["postgresql://postgres@127.0.0.1/test_test", ["--repetitions", "100"]],
      ["postgresql://postgres@127.0.0.1/test_test", ["--mode", "unbounded"]],
      ["postgresql://postgres@127.0.0.1/test_test", ["--port", "0"]],
    ]) {
      const child = spawnSync(process.execPath, [...base, ...extra], { windowsHide: true, encoding: "utf8", timeout: 5000, maxBuffer: 1024 * 1024, env: { ...process.env, TEST_DATABASE_URL: database } });
      assert.notEqual(child.status, 0); assert.match(child.stderr, /Asset profile failed/);
      assert.doesNotMatch(child.stderr, /synthetic-sensitive-value/); await assert.rejects(stat(output), { code: "ENOENT" });
    }
    const interval = spawnSync(process.execPath, ["--import", new URL("../../scripts/performance-sampler.mjs", import.meta.url).href, "-e", ""], {
      windowsHide: true, encoding: "utf8", timeout: 5000, env: { ...process.env, PERF_SAMPLE_DIR: output, PERF_SAMPLE_INTERVAL_MS: "1" },
    });
    assert.notEqual(interval.status, 0); assert.match(interval.stderr, /Unsupported finite performance sample interval/);
    await assert.rejects(stat(output), { code: "ENOENT" });
  } finally {
    assert.equal(path.dirname(temporary), path.resolve(tmpdir())); assert.ok(path.basename(temporary).startsWith("asset-http-preflight-"));
    await rm(temporary, { recursive: true, force: true });
  }
});
