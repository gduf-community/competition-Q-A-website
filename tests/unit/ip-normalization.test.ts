import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeValidIp, resolveClientIpFromHeaders } from "@/lib/security/ip-utils";

test("single validated IP canonicalization rejects chains, zones and non-host inputs", () => {
  for (const value of ["localhost", "1.2.3.4, 8.8.8.8", "1.2.3.4:80", "[::1]", "fe80::1%3", "::/0", "001.2.3.4", "bad"]) {
    assert.equal(normalizeValidIp(value), null, value);
  }
  assert.equal(normalizeValidIp("2001:4860:4860:0:0:0:0:8888"), "2001:4860:4860::8888");
  assert.equal(normalizeValidIp("::ffff:0808:0808"), "8.8.8.8");
  assert.equal(normalizeValidIp("::ffff:8.8.8.8"), "8.8.8.8");
});

test("trusted ingress rejects spoofed alternate headers and IP chains", () => {
  const previous = process.env.WEB_TRUSTED_ORIGIN;
  try {
    process.env.WEB_TRUSTED_ORIGIN = "https://synthetic.invalid";
    assert.equal(resolveClientIpFromHeaders(new Headers({ "cf-connecting-ip": "8.8.8.8" })), null);
    assert.equal(resolveClientIpFromHeaders(new Headers({ "x-forwarded-for": "8.8.8.8, 9.9.9.9" })), null);
    assert.equal(resolveClientIpFromHeaders(new Headers({ "x-forwarded-for": "::ffff:8.8.8.8", "x-real-ip": "9.9.9.9" })), "8.8.8.8");
  } finally { if (previous === undefined) delete process.env.WEB_TRUSTED_ORIGIN; else process.env.WEB_TRUSTED_ORIGIN = previous; }
});

