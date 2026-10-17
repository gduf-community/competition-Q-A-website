import assert from "node:assert/strict";
import { test } from "node:test";
import { isPublicGeoIp, normalizeValidIp, resolveClientIpFromHeaders } from "@/lib/security/ip-utils";
import { chooseDisplayGeo, geoCoverage, localGeoResult, needsGeoEnrichment, normalizeTencentGeo } from "@/lib/security/ip-geo";
import { hydrateSituationGeoSnapshot } from "@/lib/security/situation-geo";

const local = localGeoResult({ country: "中国", province: "广东省", city: "广州", isp: "合成运营商",
  lng: 113, lat: 23, source: "cidr_map" });

test("single validated IP canonicalization rejects chains, zones and non-host inputs", () => {
  for (const value of ["localhost", "1.2.3.4, 8.8.8.8", "1.2.3.4:80", "[::1]", "fe80::1%3", "::/0", "001.2.3.4", "bad"]) {
    assert.equal(normalizeValidIp(value), null, value);
  }
  assert.equal(normalizeValidIp("2001:4860:4860:0:0:0:0:8888"), "2001:4860:4860::8888");
  assert.equal(normalizeValidIp("::ffff:0808:0808"), "8.8.8.8");
  assert.equal(normalizeValidIp("::ffff:8.8.8.8"), "8.8.8.8");
});

test("remote disclosure excludes private/reserved/documentation/multicast and transition IPs", () => {
  for (const ip of ["0.1.2.3", "10.1.2.3", "100.64.0.1", "127.1.2.3", "169.254.1.1", "172.20.1.1",
    "192.168.1.1", "192.0.0.9", "192.0.2.1", "198.18.1.1", "198.51.100.1", "203.0.113.1", "224.0.0.1",
    "255.255.255.255", "::", "::1", "::ffff:127.0.0.1", "fe80::1", "fc00::1", "ff02::1",
    "64:ff9b::808:808", "2001:db8::1", "2001:20::1", "2002:808:808::1", "3fff::1"]) assert.equal(isPublicGeoIp(ip), false, ip);
  for (const ip of ["8.8.8.8", "9.9.9.9", "2001:4860:4860::8888", "2606:4700:4700::1111"]) assert.equal(isPublicGeoIp(ip), true, ip);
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

test("field coverage, dataset expiry, source conflicts and empty remote preserve local truth", () => {
  assert.equal(geoCoverage(local), "city");
  assert.equal(needsGeoEnrichment(local), false);
  assert.equal(needsGeoEnrichment({ ...local, source: "maxmind", datasetBuiltAt: "2020-01-01T00:00:00Z" }), true);
  assert.equal(needsGeoEnrichment({ ...local, city: null }), true);
  assert.deepEqual(chooseDisplayGeo(local, null).display, local);
  const remote = { ...local, district: "合成区", province: "北京市", datasetVersion: "tencent" };
  assert.equal(chooseDisplayGeo(local, remote).conflict, true);
  assert.deepEqual(chooseDisplayGeo(local, remote).display, local);
  assert.deepEqual(chooseDisplayGeo(local, { ...remote, province: "广东" }).display, local);
  const improved = chooseDisplayGeo({ ...local, city: null }, { ...remote, province: "广东省" });
  assert.equal(improved.coverage, "city"); assert.equal(improved.conflict, false);
  assert.equal(improved.display.datasetVersion, "tencent");
});

test("Tencent normalization bounds fields and coordinates without inventing a district", () => {
  assert.equal(normalizeTencentGeo({ result: {} }), null);
  const result = normalizeTencentGeo({ result: { ad_info: { nation: "CN", province: "GD", city: "广州" }, location: { lng: 999, lat: 23 } } });
  assert.equal(result?.country, "中国"); assert.equal(result?.province, "广东省");
  assert.equal(result?.district, null); assert.equal(result?.lng, null); assert.equal(result?.lat, null);
  assert.equal(result?.coordinateSystem, "GCJ02");
});

test("valid display mapping bypasses forced rules and all MMDB snapshot inference", () => {
  assert.equal(hydrateSituationGeoSnapshot({ ip: "112.96.0.1", mapping: local }), local);
});
