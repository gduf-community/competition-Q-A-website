import assert from "node:assert/strict";
import { test } from "node:test";
import { withPublicReadTiming } from "@/lib/server/public-read-timing";

test("public read diagnostics preserve success, denial, conditional and error responses without disclosing request data", async t => {
  const logs: string[] = [];
  t.mock.method(console, "info", (...parts: unknown[]) => logs.push(parts.join(" ")));
  for (const status of [200, 204, 304, 400, 403, 429, 500, 503]) {
    const original = new Request("http://fixture.invalid/api/portal/assets?key=private-secret&version=private-version", {
      headers: { "x-request-id": "untrusted-secret", cookie: "identity-secret", authorization: "Bearer token-secret" },
    });
    const response = await withPublicReadTiming(original, "asset", async (request, measure) => {
      assert.equal(request.url, original.url);
      assert.equal(request.headers.get("authorization"), "Bearer token-secret");
      assert.notEqual(request.headers.get("x-request-id"), "untrusted-secret");
      await measure("eligibility", async () => true);
      return new Response(status === 204 || status === 304 ? null : "body", {
        status, headers: { ETag: 'W/"version"', "Cache-Control": "public, max-age=0, must-revalidate", "Retry-After": "3" },
      });
    });
    assert.equal(response.status, status);
    assert.equal(await response.text(), status === 204 || status === 304 ? "" : "body");
    assert.equal(response.headers.get("etag"), 'W/"version"');
    assert.equal(response.headers.get("retry-after"), "3");
    assert.equal(response.headers.get("cache-control"), "public, max-age=0, must-revalidate");
    assert.match(response.headers.get("x-request-id") ?? "", /^[a-f0-9-]{36}$/);
    assert.match(response.headers.get("server-timing") ?? "", /^api;dur=\d+\.\d, eligibility;dur=\d+\.\d$/);
    const diagnostic = JSON.parse(logs.at(-1)!.slice("[api:public-read:timing] ".length));
    assert.equal(diagnostic.requestId, response.headers.get("x-request-id"));
    assert.equal(diagnostic.status, status);
    assert.deepEqual(Object.keys(diagnostic.phases), ["eligibility"]);
    assert.ok(diagnostic.durationMs >= diagnostic.phases.eligibility);
  }
  assert.equal(logs.length, 8);
  assert.doesNotMatch(logs.join(""), /secret|private-version|fixture.invalid/);
});

test("public read diagnostics keep cancellation and exceptions visible with bounded log fields", async t => {
  const logs: string[] = [];
  t.mock.method(console, "info", (...parts: unknown[]) => logs.push(parts.join(" ")));
  const controller = new AbortController();
  const request = new Request("http://fixture.invalid/api/awards", { signal: controller.signal });
  const failure = new Error("sensitive SQL and credentials");
  await assert.rejects(withPublicReadTiming(request, "awards", async (correlated, measure) => {
    controller.abort();
    assert.equal(correlated.signal.aborted, true);
    return measure("query", async () => { throw failure; });
  }), error => error === failure);
  const diagnostic = JSON.parse(logs[0].slice("[api:public-read:timing] ".length));
  assert.equal(diagnostic.status, 500);
  assert.deepEqual(Object.keys(diagnostic).sort(), ["durationMs", "phases", "requestId", "resource", "status"]);
  assert.ok(diagnostic.phases.query >= 0);
  assert.doesNotMatch(logs[0], /SQL|credentials/);
});
