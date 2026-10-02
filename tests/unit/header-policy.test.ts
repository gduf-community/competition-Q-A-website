import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import nextConfig from "../../next.config";
import { applyHeaderPolicy, getSecurityHeaders, CACHE_HEADERS, PATH_CACHE_OVERRIDES, toConfigHeaders } from "@/lib/security/header-policy";
import { jsonWithPrivateNoStore, withSecurityHeaders } from "@/lib/security/response-headers";

test("explicit empty Redis credentials cannot be restored by Next production dotenv", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "competition-http-env-"));
  try {
    for (const file of [".env.local", ".env.production"]) {
      await writeFile(path.join(directory, file), "UPSTASH_REDIS_REST_URL=https://synthetic.invalid\nUPSTASH_REDIS_REST_TOKEN=synthetic-token\n");
    }
    const require = createRequire(import.meta.url);
    const envLoader = createRequire(require.resolve("next/package.json")).resolve("@next/env");
    const result = spawnSync(process.execPath, ["-e", `require(process.argv[1]).loadEnvConfig(process.argv[2]);
      require('node:assert/strict').equal(process.env.UPSTASH_REDIS_REST_URL, '');
      require('node:assert/strict').equal(process.env.UPSTASH_REDIS_REST_TOKEN, '');`, envLoader, directory], {
      windowsHide: true, encoding: "utf8", timeout: 10_000, env: { ...process.env, NODE_ENV: "production", UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: "" },
    });
    assert.equal(result.status, 0, result.stderr);
  } finally {
    if (path.dirname(path.resolve(directory)) !== path.resolve(tmpdir()) || !path.basename(directory).startsWith("competition-http-env-")) throw new Error("Unexpected environment cleanup target");
    await rm(directory, { recursive: true, force: true });
  }
});

test("Next configuration and response adapters consume one environment-specific policy", async () => {
  const rules = await nextConfig.headers!();
  assert.deepEqual(rules[0].headers, toConfigHeaders(getSecurityHeaders(process.env.NODE_ENV === "production")));
  for (const rule of rules.slice(1)) assert.deepEqual(rule.headers, toConfigHeaders(CACHE_HEADERS[PATH_CACHE_OVERRIDES[rule.source] ?? "privateNoStore"]));
  assert.ok(getSecurityHeaders(false)["Content-Security-Policy"].includes("'unsafe-eval'"));
  assert.ok(!getSecurityHeaders(true)["Content-Security-Policy"].includes("'unsafe-eval'"));
  assert.equal(getSecurityHeaders(false)["Strict-Transport-Security"], undefined);
  assert.equal(getSecurityHeaders(true)["Strict-Transport-Security"], "max-age=63072000; includeSubDomains; preload");
});

test("JSON errors override public caching while preserving status, retry and body", async () => {
  const response = jsonWithPrivateNoStore({ message: "限流" }, {
    status: 429, headers: { "Cache-Control": "public, max-age=86400", "Retry-After": "60" },
  });
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.equal(response.headers.get("retry-after"), "60");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(await response.json(), { message: "限流" });
});

test("download and stream policies preserve their transport semantics", async () => {
  const download = new Response("file", withSecurityHeaders({ headers: { "Content-Disposition": "attachment; filename=test.pdf" } }, "privateDownload"));
  assert.equal(download.headers.get("cache-control"), "private, max-age=60");
  assert.equal(download.headers.get("content-disposition"), "attachment; filename=test.pdf");
  assert.equal(await download.text(), "file");
  const stream = applyHeaderPolicy(new Response("event: ready\n\n", { headers: { "Content-Type": "text/event-stream" } }), true, "eventStream");
  assert.equal(stream.headers.get("cache-control"), "private, no-store, no-cache, no-transform, max-age=0");
  assert.equal(stream.headers.get("content-type"), "text/event-stream");
  assert.equal(stream.headers.get("x-accel-buffering"), "no");
  assert.equal(await stream.text(), "event: ready\n\n");
});
