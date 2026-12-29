import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { getDb } from "@/lib/db/client";
import { resolveCurrentSessionUser, resolveCurrentSessionUsers } from "@/lib/auth/operator-session";
import { getSituationMap, getSituationOverview, listRecentSituationAccessLogs } from "@/server/repositories/security-situation-repository";
import { buildMapPayload, calculateOverview, type SituationMetricRow } from "@/server/repositories/security-situation-metrics";
import { buildSecurityAlerts, processSecurityRuleBatch } from "@/server/services/security-rule-engine";
import { mapSecurityEventRow } from "@/server/repositories/security-event-repository";
import { securityEvents } from "@/lib/db/schema";
import { desc } from "drizzle-orm";
import { applySecurityAction, createSecurityAction, SecurityActionExecutionError } from "@/server/repositories/security-action-repository";
import { checkIpWhitelisted, invalidateIpWhitelistCache, createIpWhitelistEntry, deleteIpWhitelistEntry, getAccessPolicy, updateAccessPolicy } from "@/server/repositories/security-access-policy-repository";

const rawUrl = process.env.TEST_DATABASE_URL;
if (!rawUrl) throw new Error("TEST_DATABASE_URL is required; use a disposable loopback *_test database.");
const url = new URL(rawUrl);
if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || !/^\/[a-z0-9_]+_test$/.test(url.pathname) || url.search) {
  throw new Error("Security performance tests require a loopback PostgreSQL *_test database.");
}
const name = `security_performance_${randomUUID().replaceAll("-", "")}_test`;
const setup = new Pool({ connectionString: rawUrl });
url.pathname = `/${name}`;
const pool = new Pool({ connectionString: url.toString() });
let created = false;

test("security actions require a different current administrator and fail closed with atomic audit", async () => {
  const creator = randomUUID(), reviewer = randomUUID();
  await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,\'合成提议人\',$3),($2,\'合成复核人\',$4)', [creator, reviewer, `${creator}@example.invalid`, `${reviewer}@example.invalid`]);
  await pool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES($1,'security_admin','global'),($2,'security_admin','global')", [creator, reviewer]);
  const creatorSession = (await resolveCurrentSessionUser(creator, 0))!;
  const reviewerSession = (await resolveCurrentSessionUser(reviewer, 0))!;
  const action = await createSecurityAction({ actionType: "allow_ip", targetType: "ip", targetValue: "192.0.2.162/32", reason: "合成审计故障演练", ttlSeconds: 60, createdBy: creator });
  const timestamps = (await pool.query("SELECT expires_at = created_at + ttl_seconds * interval '1 second' AS exact_ttl, updated_at = created_at AS same_snapshot FROM security_actions WHERE id=$1", [action.id])).rows[0];
  assert.equal(timestamps.exact_ttl, true, "expiry and creation must use the same clock snapshot");
  assert.equal(timestamps.same_snapshot, true);
  for (const sessionExpiresAt of [NaN, Infinity, 0]) {
    await assert.rejects(
      applySecurityAction({ id: action.id, operation: "execute", actor: { ...reviewerSession, sessionExpiresAt } }),
      (error: unknown) => error instanceof SecurityActionExecutionError && error.status === 403,
    );
  }
  await assert.rejects(applySecurityAction({ id: action.id, operation: "execute", actor: creatorSession }), (error: unknown) => error instanceof SecurityActionExecutionError && error.status === 403);
  const trigger = async () => {
    await pool.query("CREATE FUNCTION issue162_receipt_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic mandatory audit failure'; END $$");
    await pool.query(`CREATE TRIGGER issue162_receipt_failure BEFORE INSERT ON security_action_receipts FOR EACH ROW WHEN (NEW.action_id = '${action.id}') EXECUTE FUNCTION issue162_receipt_failure()`);
  };
  const clearTrigger = async () => {
    await pool.query("DROP TRIGGER IF EXISTS issue162_receipt_failure ON security_action_receipts");
    await pool.query("DROP FUNCTION IF EXISTS issue162_receipt_failure()");
  };
  try {
    await trigger();
    await assert.rejects(applySecurityAction({ id: action.id, operation: "execute", actor: reviewerSession }));
    assert.equal((await pool.query("SELECT status FROM security_actions WHERE id=$1", [action.id])).rows[0].status, "pending");
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM ip_whitelist WHERE ip_cidr=$1", [action.targetValue])).rows[0].n, 0);
    await clearTrigger();
    const results = await Promise.allSettled([1, 2].map(() => applySecurityAction({ id: action.id, operation: "execute", actor: reviewerSession })));
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    const rejected = results.find(result => result.status === "rejected") as PromiseRejectedResult;
    assert.ok(rejected.reason instanceof SecurityActionExecutionError && rejected.reason.status === 409);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM security_action_receipts WHERE action_id=$1", [action.id])).rows[0].n, 1);
    assert.equal(await checkIpWhitelisted("192.0.2.162"), true);
    await trigger();
    await assert.rejects(applySecurityAction({ id: action.id, operation: "rollback", actor: reviewerSession }));
    assert.equal((await pool.query("SELECT status FROM security_actions WHERE id=$1", [action.id])).rows[0].status, "success");
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM ip_whitelist WHERE ip_cidr=$1", [action.targetValue])).rows[0].n, 1);
    await clearTrigger();
    const rolledBack = await applySecurityAction({ id: action.id, operation: "rollback", actor: creatorSession });
    assert.equal(rolledBack.action.status, "rolled_back");
    assert.equal(await checkIpWhitelisted("192.0.2.162"), false);
    assert.deepEqual((await pool.query("SELECT status FROM security_action_receipts WHERE action_id=$1 ORDER BY status", [action.id])).rows.map(row => row.status), ["rolled_back", "success"]);
    await pool.query("UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1", [reviewer]);
    const pending = await createSecurityAction({ actionType: "allow_ip", targetType: "ip", targetValue: "192.0.2.163/32", reason: "合成撤权演练", ttlSeconds: 60, createdBy: creator });
    await assert.rejects(applySecurityAction({ id: pending.id, operation: "execute", actor: reviewerSession }), (error: unknown) => error instanceof SecurityActionExecutionError && error.status === 403);
  } finally { await clearTrigger(); }
});

test("whitelist cache never extends an entry beyond its own expiry", async () => {
  const now = new Date(), expiresAt = new Date(now.getTime() + 5000);
  await pool.query("INSERT INTO ip_whitelist(ip_cidr,expires_at) VALUES('192.0.2.164/32',$1)", [expiresAt]);
  invalidateIpWhitelistCache();
  assert.equal(await checkIpWhitelisted("192.0.2.164", now), true);
  assert.equal(await checkIpWhitelisted("192.0.2.164", expiresAt), false);
  await pool.query("INSERT INTO ip_whitelist(ip_cidr,expires_at) VALUES('192.0.2.167/32',$1)", [expiresAt]);
  invalidateIpWhitelistCache();
  assert.equal(await checkIpWhitelisted("192.0.2.167", now), true);
  await pool.query("DELETE FROM ip_whitelist WHERE ip_cidr='192.0.2.167/32'");
  assert.equal(await checkIpWhitelisted("192.0.2.167", now), false, "another replica's rollback cannot be bypassed by this process's positive cache");
});

test("security configuration and whitelist removal roll back when mandatory audit fails", async () => {
  const id = randomUUID();
  await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,\'合成配置管理员\',$2)', [id, `${id}@example.invalid`]);
  await pool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES($1,'security_admin','global')", [id]);
  const actor = (await resolveCurrentSessionUser(id, 0))!;
  const before = await getAccessPolicy();
  const entry = await createIpWhitelistEntry({ ipCidr: "192.0.2.165/32", createdBy: id });
  for (const stale of [{ ...actor, sessionExpiresAt: NaN }, { ...actor, sessionVersion: 1 }]) {
    await assert.rejects(updateAccessPolicy({ enabled: !before.enabled, actor: stale }), /Forbidden/);
    await assert.rejects(deleteIpWhitelistEntry(entry.id, stale), /Forbidden/);
  }
  await pool.query("CREATE FUNCTION issue162_event_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic security audit failure'; END $$");
  await pool.query("CREATE TRIGGER issue162_event_failure BEFORE INSERT ON security_events FOR EACH ROW WHEN (NEW.event_type IN ('security.access_policy.updated','security.ip_whitelist.deleted')) EXECUTE FUNCTION issue162_event_failure()");
  try {
    await assert.rejects(updateAccessPolicy({ enabled: !before.enabled, actor }));
    assert.equal((await pool.query("SELECT enabled FROM access_policy WHERE id=$1", [before.id])).rows[0].enabled, before.enabled);
    await assert.rejects(deleteIpWhitelistEntry(entry.id, actor));
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM ip_whitelist WHERE id=$1", [entry.id])).rows[0].n, 1);
  } finally {
    await pool.query("DROP TRIGGER issue162_event_failure ON security_events");
    await pool.query("DROP FUNCTION issue162_event_failure()");
  }
  assert.equal((await updateAccessPolicy({ enabled: before.enabled, actor })).enabled, before.enabled);
  assert.equal(await deleteIpWhitelistEntry(entry.id, actor), true);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM security_events WHERE user_id=$1 AND event_type IN ('security.access_policy.updated','security.ip_whitelist.deleted')", [id])).rows[0].n, 2);
});
before(async () => {
  await setup.query(`CREATE DATABASE "${name}"`); created = true;
  process.env.DATABASE_URL = url.toString(); process.env.PG_SSL = "false";
  process.env.APP_DATA_MODE = "database";
  const directory = new URL("../../src/lib/db/migrations/", import.meta.url);
  const client = await pool.connect();
  try {
    for (const file of (await readdir(directory)).filter(file => file.endsWith(".sql")).sort()) {
      await client.query("BEGIN");
      try { await client.query(await readFile(new URL(file, directory), "utf8")); await client.query("COMMIT"); }
      catch (error) { await client.query("ROLLBACK"); throw new Error(`Migration failed: ${file}`, { cause: error }); }
    }
  } finally { client.release(); }
});
after(async () => {
  const globals = globalThis as typeof globalThis & { __competitionPool?: Pool; __competitionDb?: unknown };
  await globals.__competitionPool?.end(); delete globals.__competitionPool; delete globals.__competitionDb;
  await pool.end();
  try { if (created) await setup.query(`DROP DATABASE "${name}"`); } finally { await setup.end(); }
});

test("current authorization uses one joined snapshot and reuses a locked transaction connection", async () => {
  const active = randomUUID(), disabled = randomUUID();
  await pool.query(`INSERT INTO "user"(id,name,email,status,session_version) VALUES($1,'合成活动用户',$3,'active',3),($2,'合成禁用用户',$4,'disabled',0)`, [active, disabled, `${active}@example.invalid`, `${disabled}@example.invalid`]);
  await pool.query(`INSERT INTO role_assignment(user_id,role,scope_type,expires_at,revoked_at) VALUES
    ($1,'security_admin','global',NULL,NULL),($1,'super_admin','global',now()-interval '1 second',NULL),($1,'temporary_admin','global',NULL,now())`, [active]);
  getDb();
  const shared = (globalThis as typeof globalThis & { __competitionPool: Pool }).__competitionPool;
  let acquisitions = 0;
  const acquired = () => { acquisitions++; }; shared.on("acquire", acquired);
  try {
    const users = await resolveCurrentSessionUsers([active, disabled, active]);
    assert.equal(acquisitions, 1); assert.equal(users.size, 1);
    assert.deepEqual(users.get(active)!.roles, ["security_admin"]);
    assert.equal((await resolveCurrentSessionUser(active, 3))!.id, active); assert.equal(acquisitions, 2);
    assert.equal(await resolveCurrentSessionUser(active, 2), undefined);
    for (const version of ["3", 3.5, NaN]) assert.equal(await resolveCurrentSessionUser(active, version), undefined);
    await getDb().transaction(async tx => {
      const before = acquisitions;
      assert.equal((await resolveCurrentSessionUser(active, 3, tx))!.id, active);
      assert.equal(acquisitions, before, "lock-held authorization must use the same connection");
    });
  } finally { shared.removeListener("acquire", acquired); }
});

test("SQL situation aggregates all rows beyond 20000 while matching full-row rolling/geo results", async () => {
  await pool.query("TRUNCATE access_log");
  const now = new Date();
  await pool.query(`INSERT INTO access_log(ip,country,province,city,is_guangdong,is_whitelisted,is_blocked,risk_level,metadata_json,created_at)
    SELECT 'invalid-synthetic-'||(n%3),'中国',CASE WHEN n%3=0 THEN '广东' ELSE '北京' END,
    CASE WHEN n%3=0 THEN '广州' ELSE NULL END,n%3=0,n%3=1,n%3=2,
    CASE WHEN n%3=2 THEN 'high' ELSE 'low' END,
    jsonb_build_object('lng',113.2+(n%3),'lat',23.1+(n%3),'unneeded',repeat('x',256)),
    $1::timestamptz - n * interval '1 second' FROM generate_series(1,20010) n`, [now]);
  const raw = await pool.query(`SELECT ip,country,province,city,isp,is_guangdong AS "isGuangdong",is_whitelisted AS "isWhitelisted",
    is_blocked AS "isBlocked",risk_level AS "riskLevel",metadata_json AS metadata,created_at AS "createdAt" FROM access_log ORDER BY created_at DESC`);
  const rows: SituationMetricRow[] = raw.rows.map(row => ({ ...row, createdAt: row.createdAt.toISOString() }));
  const [overview, map] = await Promise.all([getSituationOverview(now), getSituationMap(now)]);
  assert.equal(overview.windows.twentyFourHours.total, 20010);
  assert.deepEqual(overview, calculateOverview(rows, now));
  assert.deepEqual(map, buildMapPayload(rows));
  assert.equal(map.stats.total, 20010); assert.ok(map.points.length <= 200);
});

test("SSE keyset keeps same-timestamp events and PostgreSQL sub-millisecond cursor precision", async () => {
  await pool.query("TRUNCATE access_log");
  const start = new Date().toISOString().replace(/\.\d{3}Z$/, ".123456Z");
  await pool.query(`INSERT INTO access_log(ip,is_guangdong,is_whitelisted,is_blocked,created_at)
    SELECT 'invalid-cursor',false,false,false,$1::timestamptz FROM generate_series(1,3)`, [start]);
  const rows = await listRecentSituationAccessLogs({ after: { createdAt: start, id: 0 }, limit: 2 });
  assert.equal(rows.length, 2); assert.match(rows[0].createdAt, /123456/);
  const tail = await listRecentSituationAccessLogs({ after: rows[1], limit: 2 });
  assert.equal(tail.length, 1); assert.ok(tail[0].id > rows[1].id);
  assert.equal((await listRecentSituationAccessLogs({ after: tail[0], limit: 2 })).length, 0);
});

test("rule processor retries transactionally, handles late events and expires windows without GET", async () => {
  await pool.query("TRUNCATE security_events,security_alerts,security_actions,security_rule_target CASCADE");
  const now = new Date("2026-12-04T10:05:00.500Z");
  await pool.query(`INSERT INTO security_events(source,event_type,ip,created_at)
    SELECT 'synthetic','auth.login.failed','198.51.100.12',$1::timestamptz - interval '10 minutes' + n * interval '1 millisecond'
    FROM generate_series(1,21) n`, [now]);
  assert.equal((await pool.query("SELECT count(*)::int n FROM security_alerts")).rows[0].n, 0);
  assert.equal((await processSecurityRuleBatch(now)).events, 21);
  let alert = (await pool.query("SELECT * FROM security_alerts")).rows[0];
  assert.equal(alert.event_count, 21);
  const updated = alert.updated_at.getTime();
  await processSecurityRuleBatch(now);
  assert.equal((await pool.query("SELECT updated_at FROM security_alerts")).rows[0].updated_at.getTime(), updated);
  await pool.query("UPDATE security_alerts SET status='ack'");
  const boundary = new Date(now.getTime() + 2);
  assert.ok((await processSecurityRuleBatch(boundary)).targets > 0);
  alert = (await pool.query("SELECT * FROM security_alerts")).rows[0];
  assert.equal(alert.event_count, 20); assert.equal(alert.status, "ack");
  // A newly persisted event with an older event time still enters the next dirty batch.
  await pool.query(`INSERT INTO security_events(source,event_type,ip,created_at) VALUES('synthetic','auth.login.failed','198.51.100.12',$1)`, [new Date(now.getTime() - 1000)]);
  await processSecurityRuleBatch(boundary);
  const events = (await getDb().select().from(securityEvents).orderBy(desc(securityEvents.createdAt))).filter(row => row.createdAt.getTime() >= boundary.getTime() - 600_000).map(mapSecurityEventRow);
  const expected = buildSecurityAlerts(events, [], boundary).find(input => input.ruleId === "AUTH_LOGIN_FAIL_IP_BURST")!;
  assert.equal((await pool.query("SELECT event_count FROM security_alerts WHERE fingerprint=$1", [expected.fingerprint])).rows[0].event_count, expected.eventCount);
  await pool.query(`CREATE FUNCTION synthetic_fail_alert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$;
    CREATE TRIGGER synthetic_fail_alert BEFORE INSERT ON security_alerts FOR EACH ROW EXECUTE FUNCTION synthetic_fail_alert()`);
  await pool.query(`INSERT INTO security_events(source,event_type,ip,path,created_at) VALUES('synthetic','request.suspicious_path','198.51.100.13','/.env',$1)`, [boundary]);
  await assert.rejects(processSecurityRuleBatch(boundary));
  assert.equal((await pool.query("SELECT count(*)::int n FROM security_events WHERE rule_processed_at IS NULL")).rows[0].n, 1);
  await pool.query("DROP TRIGGER synthetic_fail_alert ON security_alerts; DROP FUNCTION synthetic_fail_alert()");
  const lock = await pool.connect();
  try {
    await lock.query("BEGIN"); await lock.query("SELECT pg_advisory_xact_lock(867091234)");
    assert.equal((await processSecurityRuleBatch(boundary)).events, 0);
  } finally { await lock.query("ROLLBACK"); lock.release(); }
  assert.equal((await processSecurityRuleBatch(boundary)).events, 1);
  assert.equal((await pool.query("SELECT count(*)::int n FROM security_alerts WHERE rule_id='SCANNER_SENSITIVE_PATH'")).rows[0].n, 1);
});
