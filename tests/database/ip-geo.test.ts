import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { before, after, beforeEach, test } from "node:test";
import { Pool } from "pg";
import { getDb } from "@/lib/db/client";
import { registerIpGeo, readIpGeoMappings, ipGeoReadMetrics } from "@/server/repositories/security-ip-geo-repository";
import { createAccessLog } from "@/server/repositories/security-access-log-repository";
import { emitSecurityEvent } from "@/server/repositories/security-event-repository";
import { runIpGeoWorker } from "@/server/services/security-ip-geo-worker";
import { hydrateSituationGeoSnapshot, resolveSituationGeo } from "@/lib/security/situation-geo";
import { evaluateSituationAccessDecision } from "@/lib/security/situation-policy";

const rawUrl = process.env.TEST_DATABASE_URL;
if (!rawUrl) throw new Error("TEST_DATABASE_URL is required; use a disposable loopback *_test database.");
const url = new URL(rawUrl);
if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
  !/^\/[a-z0-9_]+_test$/.test(url.pathname) || url.search) throw new Error("Only explicit loopback *_test databases without URL options are accepted.");
const databaseName = `ip_geo_${randomUUID().replaceAll("-", "")}_test`;
const setup = new Pool({ connectionString: rawUrl, connectionTimeoutMillis: 5000 });
url.pathname = `/${databaseName}`;
const pool = new Pool({ connectionString: url.toString(), max: 4, connectionTimeoutMillis: 5000 });
let created = false;
const previousEnv = { ...process.env };

before(async () => {
  await setup.query(`CREATE DATABASE "${databaseName}"`); created = true;
  process.env.DATABASE_URL = url.toString(); process.env.APP_DATA_MODE = "database";
  process.env.SECURITY_GEO_CIDR_MAP = JSON.stringify([
    { cidr: "9.9.9.2/32", country: "中国", province: "广东省", city: "广州" },
    { cidr: "9.9.9.0/24", country: "中国", province: "广东省" },
    { cidr: "8.8.8.8/32", country: "中国", province: "广东省", city: "广州" },
  ]);
  const files = (await readdir("src/lib/db/migrations")).filter(file => file.endsWith(".sql")).sort();
  for (let replay = 0; replay < 2; replay++) for (const file of files) {
    const client = await pool.connect();
    try { await client.query("BEGIN"); await client.query(await readFile(`src/lib/db/migrations/${file}`, "utf8")); await client.query("COMMIT"); }
    catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
  }
});
after(async () => {
  await (globalThis as typeof globalThis & { __competitionPool?: Pool }).__competitionPool?.end();
  await pool.end();
  if (created) await setup.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  await setup.end(); process.env = previousEnv;
});
beforeEach(async () => {
  await pool.query("TRUNCATE ip_geo_mapping, ip_geo_daily_budget, access_log, security_events CASCADE");
  process.env.IP_GEO_WORKER_ENABLED = "true"; process.env.IP_GEO_TENCENT_TERMS_CONFIRMED = "true";
  process.env.TENCENT_MAP_KEY = "synthetic-test-key"; process.env.IP_GEO_QPS = "10";
  process.env.IP_GEO_DAILY_BUDGET = "100"; process.env.IP_GEO_BATCH_SIZE = "100"; process.env.IP_GEO_TIMEOUT_MS = "100";
});
const snapshot = () => pool.query("SELECT *, host(ip) AS ip, xmin::text AS row_version FROM ip_geo_mapping ORDER BY ip_geo_mapping.ip");
const tencent = (ip: string, province = "广东省", city = "广州") => Response.json({ status: 0,
  result: { ip, ad_info: { nation: "中国", province, city }, location: { lng: 113.2644, lat: 23.1291 } } });
const fakeFetch = (handler: (url: URL, init?: RequestInit) => Promise<Response> | Response): typeof fetch =>
  async (input, init) => handler(new URL(String(input)), init);

test("1000 concurrent access logs deduplicate IP, cache local lookup and never call Tencent", async () => {
  let networkCalls = 0; const original = globalThis.fetch;
  globalThis.fetch = async () => { networkCalls++; throw new Error("network forbidden on real-time path"); };
  try {
    const start = performance.now();
    await Promise.all(Array.from({ length: 1000 }, (_, index) => createAccessLog({
      ip: index % 2 ? "9.9.9.9" : "::ffff:9.9.9.9", isGuangdong: true, isBlocked: false,
      isWhitelisted: false, riskLevel: "low", country: "中国", province: "广东省", metadata: { synthetic: true },
    })));
    const rows = await snapshot();
    assert.equal(rows.rowCount, 1); assert.equal(rows.rows[0].status, "pending_enrichment");
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM access_log")).rows[0].n, 1000);
    assert.equal(networkCalls, 0);
    console.log(JSON.stringify({ evidence: "ip-geo-1000", durationMs: performance.now() - start, local: ipGeoReadMetrics, memory: process.memoryUsage() }));
  } finally { globalThis.fetch = original; }
});

test("identical registrations avoid tuple rewrites, canonical IPv6 and events reuse the independent map", async () => {
  await registerIpGeo("9.9.9.9"); const first = (await snapshot()).rows[0];
  await registerIpGeo("9.9.9.9"); const second = (await snapshot()).rows[0];
  assert.equal(first.row_version, second.row_version);
  await emitSecurityEvent({ source: "synthetic", eventType: "auth.login", ip: "::ffff:9.9.9.9" });
  assert.equal((await snapshot()).rowCount, 1);
  await registerIpGeo("2001:4860:4860:0:0:0:0:8888"); await registerIpGeo("2001:4860:4860::8888");
  assert.equal((await snapshot()).rowCount, 2);
  await assert.rejects(createAccessLog({ ip: "spoofed", isGuangdong: false, isWhitelisted: false, isBlocked: true, riskLevel: "high" }), /IP/);
});

test("weekly worker queries each due public IP once, avoids full local results and keeps historical decisions", async () => {
  await Promise.all(["9.9.9.9", "8.8.8.8", "127.0.0.1", "192.0.2.1", "fc00::1"].map(ip => registerIpGeo(ip)));
  await createAccessLog({ ip: "9.9.9.9", isGuangdong: true, isWhitelisted: false, isBlocked: true, riskLevel: "high" });
  const historical = (await pool.query("SELECT * FROM access_log")).rows;
  const requested: string[] = [];
  const fetcher = fakeFetch(url => { assert.equal(url.origin, "https://apis.map.qq.com");
    const ip = url.searchParams.get("ip")!; requested.push(ip); return tencent(ip); });
  const first = await runIpGeoWorker(pool, { fetcher });
  const tuples = (await snapshot()).rows;
  const second = await runIpGeoWorker(pool, { fetcher });
  assert.deepEqual(requested, ["9.9.9.9"]); assert.equal(first.enriched, 1); assert.equal(second.calls, 0);
  console.log(JSON.stringify({ evidence: "ip-geo-worker-fixture", first, second, requested: requested.length }));
  assert.deepEqual((await snapshot()).rows, tuples);
  assert.deepEqual((await pool.query("SELECT * FROM access_log")).rows, historical);
  const mappings = await readIpGeoMappings(["9.9.9.9"]);
  assert.equal(hydrateSituationGeoSnapshot({ ip: "9.9.9.9", mapping: mappings.get("9.9.9.9") }).city, "广州");
  await pool.query("DELETE FROM access_log; DELETE FROM security_events");
  assert.equal((await readIpGeoMappings(["9.9.9.9"])).size, 1);
});

test("concurrent workers serialize and a live per-IP lease is skipped", async () => {
  await registerIpGeo("9.9.9.9");
  let release!: () => void; let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { started = resolve; });
  const first = runIpGeoWorker(pool, { fetcher: fakeFetch(async url => { started(); await gate; return tencent(url.searchParams.get("ip")!); }) });
  await ready;
  const second = await runIpGeoWorker(pool, { fetcher: fakeFetch(() => { throw new Error("must not run"); }) });
  assert.equal(second.state, "already_running"); release(); await first;
  await registerIpGeo("9.9.9.10");
  await pool.query("UPDATE ip_geo_mapping SET lease_token=$1, lease_until=now()+interval '1 hour' WHERE ip='9.9.9.10'", [randomUUID()]);
  assert.equal((await runIpGeoWorker(pool, { fetcher: fakeFetch(() => { throw new Error("leased"); }) })).calls, 0);
  await pool.query("UPDATE ip_geo_mapping SET lease_until=now()-interval '1 second' WHERE ip='9.9.9.10'");
  assert.equal((await runIpGeoWorker(pool, { fetcher: fakeFetch(url => tencent(url.searchParams.get("ip")!)) })).calls, 1);
});

test("late worker completion cannot overwrite a replaced claim token", async () => {
  await registerIpGeo("9.9.9.9");
  const replacement = randomUUID();
  const result = await runIpGeoWorker(pool, { fetcher: fakeFetch(async url => {
    await pool.query("UPDATE ip_geo_mapping SET lease_token=$1, lease_until=now()+interval '1 hour'", [replacement]);
    return tencent(url.searchParams.get("ip")!);
  }) });
  assert.equal(result.leaseLost, 1); assert.equal(result.enriched, 0);
  const row = (await snapshot()).rows[0];
  assert.equal(row.remote_result, null); assert.equal(row.lease_token, replacement);
});

test("durable budget, per-run slice, QPS and retry after restart", async () => {
  for (const ip of ["9.9.9.3", "9.9.9.4", "9.9.9.5"]) await registerIpGeo(ip);
  process.env.IP_GEO_DAILY_BUDGET = "2"; process.env.IP_GEO_BATCH_SIZE = "1";
  const times: number[] = []; const fetcher = fakeFetch(url => { times.push(Date.now()); return tencent(url.searchParams.get("ip")!); });
  assert.equal((await runIpGeoWorker(pool, { fetcher })).calls, 1);
  assert.equal((await runIpGeoWorker(pool, { fetcher })).calls, 1);
  assert.equal((await runIpGeoWorker(pool, { fetcher })).calls, 0);
  assert.ok(times[1] - times[0] >= 80, "durable QPS spacing");
  assert.equal((await pool.query("SELECT calls FROM ip_geo_daily_budget")).rows[0].calls, 2);
});

for (const [name, handler, expected] of [
  ["429", () => new Response(null, { status: 429 }), "rate_limit"],
  ["5xx", () => new Response(null, { status: 503 }), "upstream"],
  ["quota", () => Response.json({ status: 121 }), "quota"],
  ["invalid key", () => Response.json({ status: 190 }), "key"],
  ["invalid JSON", () => new Response("invalid"), "invalid_response"],
  ["wrong IP", () => tencent("8.8.8.8"), "invalid_response"],
  ["network", () => { throw new Error("synthetic offline"); }, "network"],
] as const) test(`provider ${name} preserves local geography and backs off`, async () => {
  await registerIpGeo("9.9.9.9"); const local = (await snapshot()).rows[0].local_result;
  const policyInput = { ...resolveSituationGeo({ ip: "9.9.9.9" }), isWhitelisted: false, isAdmin: false, isLocalIp: false,
    policy: { allowProvinces: ["广东省"], allowLocalhost: true, adminBypass: true, allowWhitelist: true, blockUnknownRegion: true } };
  const decision = evaluateSituationAccessDecision(policyInput);
  const result = await runIpGeoWorker(pool, { fetcher: fakeFetch(handler) });
  assert.equal(result.errors[expected], 1);
  const row = (await snapshot()).rows[0]; assert.deepEqual(row.local_result, local);
  assert.equal(row.status, "failed"); assert.equal(row.lease_token, null);
  assert.ok(row.next_retry_at > new Date()); assert.equal(row.attempts, 1);
  assert.deepEqual(evaluateSituationAccessDecision(policyInput), decision);
  assert.equal((await runIpGeoWorker(pool, { fetcher: fakeFetch(() => { throw new Error("no repeat"); }) })).calls, 0);
});

test("timeout cancels transport, missing Key/terms remain disabled without DB access", async () => {
  await registerIpGeo("9.9.9.9");
  const result = await runIpGeoWorker(pool, { fetcher: fakeFetch((_url, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener("abort", () => reject(new Error("synthetic timeout")), { once: true });
  })) });
  assert.equal(result.errors.timeout, 1);
  delete process.env.TENCENT_MAP_KEY;
  assert.equal((await runIpGeoWorker({ connect: () => { throw new Error("DB must not be used"); } } as unknown as Pool)).state, "disabled");
  process.env.TENCENT_MAP_KEY = "synthetic"; delete process.env.IP_GEO_TENCENT_TERMS_CONFIRMED;
  assert.equal((await runIpGeoWorker({ connect: () => { throw new Error("DB must not be used"); } } as unknown as Pool)).state, "disabled");
});

test("empty remote, source conflicts, mapping movement and expiry preserve provenance", async () => {
  await registerIpGeo("9.9.9.9");
  await runIpGeoWorker(pool, { fetcher: fakeFetch(() => Response.json({ status: 347 })) });
  assert.equal((await snapshot()).rows[0].status, "checked");
  assert.equal((await runIpGeoWorker(pool, { fetcher: fakeFetch(() => { throw new Error("empty results are cached"); }) })).calls, 0);
  await pool.query("UPDATE ip_geo_mapping SET next_retry_at=now()-interval '1 second'");
  await runIpGeoWorker(pool, { fetcher: fakeFetch(url => tencent(url.searchParams.get("ip")!, "北京市", "北京")) });
  let row = (await snapshot()).rows[0]; assert.equal(row.conflict, true);
  assert.equal(row.display_result.province, "广东省"); assert.equal(row.remote_result.province, "北京市");
  await pool.query("UPDATE ip_geo_mapping SET next_retry_at=now()-interval '1 second'");
  await runIpGeoWorker(pool, { fetcher: fakeFetch(url => tencent(url.searchParams.get("ip")!)) });
  row = (await snapshot()).rows[0]; assert.equal(row.conflict, false); assert.equal(row.display_result.city, "广州");
  await pool.query("UPDATE ip_geo_mapping SET expires_at=now()-interval '1 second'");
  assert.equal((await readIpGeoMappings(["9.9.9.9"])).size, 0);
  await pool.query("UPDATE ip_geo_mapping SET last_seen_at=now()-interval '100 days'");
  const cleanup = await runIpGeoWorker(pool, { maintenanceOnly: true });
  assert.equal(cleanup.deleted, 1); assert.equal((await snapshot()).rowCount, 0);
});

test("mapping storage failure cannot suppress the existing audit insert", async () => {
  await pool.query("ALTER TABLE ip_geo_mapping RENAME TO ip_geo_mapping_unavailable");
  try {
    const row = await createAccessLog({ ip: "9.9.9.9", isGuangdong: true, isWhitelisted: false, isBlocked: true, riskLevel: "high" });
    assert.equal(row.isBlocked, true); assert.equal(row.riskLevel, "high");
  } finally { await pool.query("ALTER TABLE ip_geo_mapping_unavailable RENAME TO ip_geo_mapping"); }
  assert.ok(getDb());
});
