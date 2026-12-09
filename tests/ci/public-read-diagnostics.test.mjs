import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDiagnosticOptions, readSafeTimings, runDiagnostics } from "../../scripts/public-read-diagnostics.mjs";

import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const args = ["--api-origin", "http://127.0.0.1:3001", "--web-origin", "http://127.0.0.1:3000", "--web-sha", "a".repeat(40)];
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
