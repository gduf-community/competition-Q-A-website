import assert from "node:assert/strict";
import { test } from "node:test";
import nextConfig from "../../next.config";
import { applyHeaderPolicy, getSecurityHeaders, CACHE_HEADERS, PATH_CACHE_OVERRIDES, toConfigHeaders } from "@/lib/security/header-policy";
import { jsonWithPrivateNoStore, withSecurityHeaders } from "@/lib/security/response-headers";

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
