// Run with --test-name-pattern="participation HTTP" (or the named browser fixture).
// Install the same ephemeral PostgreSQL and production server hooks before registering these cases.
import "./security-http.test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { after, beforeEach, afterEach, test } from "node:test";
import type { ChildProcess } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { Pool } from "pg";
import { encode } from "next-auth/jwt";
import * as XLSX from "xlsx";

const browserDoneFile = process.env.TEST_BROWSER_DONE_FILE;
const webDirectory = process.env.TEST_WEB_DIRECTORY;
const port = Number(process.env.TEST_HTTP_PORT ?? 55440);
const apiOrigin = "http://127.0.0.1:" + port;
const origin = webDirectory ? "http://127.0.0.1:" + (port + 1) : apiOrigin;
const secret = "http-regression-synthetic-secret-32-characters";
const serviceToken = "c".repeat(64);
const cookieName = "__Secure-authjs.session-token";
const csrf = "synthetic-csrf-token";

// Observe only the synthetic API subprocess started by the paired test harness.
let serverOutput = "";
let observingApi = false;
const children = channel("child_process");
function observeApi(message: unknown) {
  const { process: child } = message as { process: ChildProcess };
  child.once("spawn", () => {
    if (!child.spawnargs.some(arg => arg.replaceAll("\\", "/").endsWith("/build/api/server.js"))) return;
    for (const stream of [child.stdout, child.stderr]) {
      assert.ok(stream);
      stream.on("data", chunk => { serverOutput = (serverOutput + String(chunk)).slice(-131072); });
    }
    observingApi = true;
  });
}
children.subscribe(observeApi);
after(() => { children.unsubscribe(observeApi); });

let pool: Pool;
let adminId: string, studentCookie: string;

beforeEach(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  const expected = new URL(process.env.TEST_DATABASE_URL!);
  assert.match(url.pathname, /^\/http_[a-f0-9]{32}_test$/);
  assert.equal(url.host, expected.host);
  assert.notEqual(url.pathname, expected.pathname);
  pool = new Pool({ connectionString: url.toString() });
  adminId = (await piiOperator([{ role: "super_admin" }])).id;
  studentCookie = (await piiOperator([{ role: "student_user" }])).cookie;
});
afterEach(async () => { await pool?.end(); });

function apiRequest(route: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", "Bearer " + serviceToken);
  headers.set("x-forwarded-host", new URL(origin).host);
  headers.set("x-forwarded-proto", "http");
  if (!headers.has("x-forwarded-for")) headers.set("x-forwarded-for", "127.0.0.1");
  return fetch(apiOrigin + route, { ...init, headers, redirect: "manual", signal: init.signal ?? AbortSignal.timeout(5000) });
}

function assertSecurity(response: Response, privateResponse = false) {
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("strict-transport-security"), "max-age=63072000; includeSubDomains; preload");
  assert.ok(response.headers.get("content-security-policy")?.includes("frame-ancestors 'none'"));
  assert.ok(!response.headers.get("content-security-policy")?.includes("'unsafe-eval'"));
  assert.equal(response.headers.get("x-powered-by"), null);
  if (privateResponse) {
    const cache = response.headers.get("cache-control") ?? "";
    assert.ok(cache.includes("private") && cache.includes("no-store") && cache.includes("max-age=0"));
  }
}

async function piiOperator(grants: Array<{role:string; competitionId?:string; expiresAt?:Date; revokedAt?:Date}>) {
  const id=randomUUID();
  await pool.query('INSERT INTO "user"(id,name,email) VALUES ($1,\'合成PII操作者\',$2)',[id,`${id}@example.invalid`]);
  const grantIds:string[]=[];
  for(const grant of grants) {
    const result=await pool.query("INSERT INTO role_assignment(user_id,role,scope_type,competition_id,expires_at,revoked_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",[id,grant.role,grant.competitionId?"competition":"global",grant.competitionId??null,grant.expiresAt??null,grant.revokedAt??null]);
    grantIds.push(result.rows[0].id);
  }
  // Forged stale role claims in a correctly signed cookie still cannot authorize PII.
  const cookie=`${cookieName}=${await encode({token:{uid:id,role:"super_admin",roles:["super_admin"]},secret,salt:cookieName})}; competition_csrf_token=${csrf}`;
  return {id,cookie,grantIds};
}

async function analyticsFixture() {
  const one = randomUUID(), two = randomUUID(), owner = randomUUID();
  await pool.query('INSERT INTO "user"(id,name,email) VALUES ($1,$2,$3)', [owner,"synthetic",owner+"@example.invalid"]);
  for (const id of [one, two]) {
    await pool.query("INSERT INTO competition(id,slug,title,category,summary,department) VALUES ($1,$2,'合成比赛','数学','测试','学院')", [id,id]);
    const form = (await pool.query("INSERT INTO registration_form(competition_id) VALUES ($1) RETURNING id", [id])).rows[0].id;
    const version = (await pool.query("INSERT INTO registration_form_version(form_id,version_no) VALUES ($1,1) RETURNING id", [form])).rows[0].id;
    await pool.query("INSERT INTO registration(registration_no,competition_id,form_version_id,applicant_user_id,apply_mode,status) VALUES ($1,$2,$3,$4,'team','submitted')", [id.slice(0,20),id,version,owner]);
  }
  const empty = randomUUID();
  const student = { userId: owner, accountKind: "student", name: "synthetic-analytics-student",
    grade: "2024", major: "数学", college: "测试学院" };
  await pool.query(`UPDATE "user" SET analytics_student_kind='student',email_verified=now(),
    grade=$2,major=$3,college=$4 WHERE id=$1`, [owner, student.grade, student.major, student.college]);
  await pool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES($1,'student_user','global')", [owner]);
  await pool.query(`INSERT INTO competition(id,slug,title,category,summary,department,status)
    VALUES($1,$2,'参赛验证空场','数学','测试','学院','finished')`, [empty, empty]);
  for (const id of [one, two]) {
    const team = id === one;
    const mode = team ? "team" : "individual";
    const title = team ? "参赛验证团队赛" : "参赛验证个人赛";
    await pool.query(`UPDATE competition SET title=$2,status='finished',registration_mode=$3,
      registration_start_at='2026-01-01T00:00Z',registration_end_at='2026-01-07T00:00Z' WHERE id=$1`, [id, title, mode]);
    await pool.query(`INSERT INTO competition_registration_window(competition_id,episode_id,window_version,
      start_at,end_at,effective_from,source,reason)
      SELECT id,gen_random_uuid(),1,registration_start_at,registration_end_at,'2025-12-31T00:00Z','live','synthetic'
      FROM competition WHERE id=$1`, [id]);
    await pool.query(`INSERT INTO competition_registration_publication(competition_id,occurred_at,source,confidence,reason)
      VALUES($1,'2025-12-31T16:00Z','status-transition','confirmed','synthetic')`, [id]);
    const payload = team ? { teamName: "=synthetic-analytics-team" } : {};
    const submitted = team ? "2026-01-01T16:00:00Z" : "2026-01-02T00:00:00Z";
    const { rows: [registration] } = await pool.query(`UPDATE registration SET status='approved',apply_mode=$2,
      revision_no=1,applicant_snapshot_json=$3,payload_json=$4,submitted_at=$5,approved_at='2026-01-03T00:00Z'
      WHERE competition_id=$1 AND applicant_user_id=$6 RETURNING id,form_version_id`, [id, mode, student, payload, submitted, owner]);
    await pool.query(`INSERT INTO registration_revision(registration_id,revision_no,action_type,applicant_snapshot_json,
      payload_snapshot_json,form_version_id,created_by,created_at) VALUES($1,1,'submit',$2,$3,$4,$5,$6)`,
      [registration.id, student, payload, registration.form_version_id, owner, submitted]);
    await pool.query(`INSERT INTO registration_audit_log(registration_id,revision_no,from_status,to_status,action,
      operator_user_id,operator_role,comment,created_at)
      VALUES ($1,1,'submitted','submitted','submit',$2,'student_user','synthetic',$3),
             ($1,1,'submitted','approved','approve',$4,'super_admin','synthetic','2026-01-03T00:00Z')`,
      [registration.id, owner, submitted, adminId]);
  }
  return { one, two, empty, owner, student };
}

if (process.env.TEST_ANALYTICS_BROWSER_FIXTURE) test("analytics browser verification fixture", async () => {
  if (!browserDoneFile || !webDirectory) throw new Error("Browser verification requires the paired disposable harness");
  const { one, two, empty } = await analyticsFixture();
  await writeFile(process.env.TEST_ANALYTICS_BROWSER_FIXTURE!, JSON.stringify({ origin, one, two, empty }));
});

test("participation HTTP reconciles chart, distribution, student drilldown and export with current grants", async () => {
  const { one, two, empty, owner, student } = await analyticsFixture();
  const scoped = await piiOperator([{ role: "competition_admin", competitionId: one }]);
  const global = await piiOperator([{ role: "business_admin" }]);
  const viewer = await piiOperator([{ role: "analytics_viewer" }]);
  const root = "/api/admin/analytics/competitions";
  const base = root + "/" + one;
  const privateData = new RegExp([student.name, owner, "@example.invalid", "participant_key", "synthetic-analytics-team"].join("|"));
  const call = async (path: string, cookie: string, status = 200, body?: object) => {
    const response = await apiRequest(path, {
      headers: { cookie, origin, "x-csrf-token": csrf, "content-type": "application/json" },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
    assert.equal(response.status, status, path + " returned " + response.status);
    assertSecurity(response, true);
    if (status >= 400 || !path.includes("/participants")) {
      assert.doesNotMatch(await response.clone().text(), privateData);
      assert.ok(!response.headers.has("Content-Disposition"));
    }
    return response;
  };
  const denied = async (cookie: string, status: number, path = base, aggregate = status) => {
    for (const suffix of ["/overview", "/distribution", "/trend"]) await call(path + suffix, cookie, aggregate);
    const people = path + "/participants";
    await call(people, cookie, status);
    for (const suffix of ["/query", "/detail", "/export"]) await call(people + suffix, cookie, status, {});
  };
  await denied("competition_csrf_token=" + csrf, 401);
  await denied(studentCookie, 403);
  await denied(viewer.cookie, 403, base, 200);
  await denied((await piiOperator([{ role: "temporary_admin", expiresAt: new Date(0) }])).cookie, 403);
  await denied(scoped.cookie, 403, root + "/" + two);
  const overview = await (await call(base + "/overview", scoped.cookie)).json();
  const list = await (await call(root, scoped.cookie)).json();
  assert.equal(list.total, 1);
  assert.deepEqual(list.competitions[0], overview.competition);
  assert.equal(overview.competition.counts.participantCount, 1);
  assert.ok(overview.capabilities.canExportParticipants);
  const emptyOverview = await (await call(root + "/" + empty + "/overview", viewer.cookie)).json();
  assert.equal(emptyOverview.competition.counts.participantCount, 0);
  assert.equal(emptyOverview.competition.entryPublishedAt, null);
  assert.equal(emptyOverview.capabilities.canReadParticipants, false);

  const { snapshotToken } = overview;
  const pinned = "?snapshotToken=" + snapshotToken;
  const distribution = await (await call(base + "/distribution" + pinned, scoped.cookie)).json();
  for (const rows of [distribution.byGrade, distribution.byMajor, distribution.joint]) {
    assert.equal(rows.reduce((n: number, row: { count: number }) => n + row.count, 0), 1);
  }
  const cell = distribution.joint.find((row: { count: number }) => row.count === 1);
  assert.equal(cell.grade, student.grade);
  assert.equal(cell.major, student.major);
  assert.ok(cell.rateNumerator <= cell.populationCount && cell.platformParticipationRate <= 1);
  const trend = await (await call(base + "/trend" + pinned, scoped.cookie)).json();
  assert.equal(trend.daily.at(-1).cumulative, 1);
  assert.equal(trend.daily.at(-1).effective, 1);
  assert.equal(trend.lifecycle.at(-1).count, 1);
  const day = trend.daily.find((row: { added: number }) => row.added === 1);
  assert.equal(day.date, "2026-01-02");
  const people = base + "/participants";
  for (const point of [day, cell]) {
    const page = await (await call(people + "/query", scoped.cookie, 200, { snapshotToken, ...point.drilldownFilter })).json();
    assert.equal(page.total, point.count ?? point.added);
    assert.equal(page.participants[0].name, student.name);
    assert.ok(!JSON.stringify(page).includes(owner));
  }
  const query = { name: student.name, snapshotToken };
  const page = await (await call(people + "/query", scoped.cookie, 200, query)).json();
  const { participantId } = page.participants[0];
  const detail = await (await call(people + "/detail", scoped.cookie, 200, { ...query, participantId })).json();
  assert.deepEqual(detail.relations.map((r: { competitionId: string }) => r.competitionId), [one]);
  const full = await (await call(people, global.cookie)).json();
  const history = await (await call(people + "/detail", global.cookie, 200,
    { snapshotToken: full.snapshotToken, participantId })).json();
  assert.deepEqual(history.relations.map((r: { competitionId: string }) => r.competitionId), [one, two]);
  await call(people + "/detail", scoped.cookie, 404, { ...query, participantId: randomUUID() });
  const exported = await call(people + "/export", scoped.cookie, 200, query);
  assert.match(exported.headers.get("Content-Disposition")!, /participants\.xlsx/);
  const book = XLSX.read(await exported.arrayBuffer());
  assert.equal(book.Sheets[book.SheetNames[0]].A2.v, student.name);
  assert.equal(book.Sheets[book.SheetNames[0]].H2.v, "'=synthetic-analytics-team");
  const { rows } = await pool.query("SELECT metadata_json FROM event_log WHERE user_id=$1 AND event_type='admin.participation.export'", [scoped.id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].metadata_json.rowCount, 1);
  assert.doesNotMatch(JSON.stringify(rows), privateData);
  assert.ok(observingApi, "expected both API output streams");
  assert.doesNotMatch(serverOutput, privateData);

  await pool.query(`CREATE FUNCTION fail_student_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.event_type='admin.participation.export' THEN RAISE EXCEPTION 'synthetic'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER student_receipt BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION fail_student_receipt()`);
  try { await call(people + "/export", scoped.cookie, 503, query); }
  finally { await pool.query("DROP TRIGGER student_receipt ON event_log; DROP FUNCTION fail_student_receipt()"); }
  await pool.query("UPDATE registration SET status='withdrawn' WHERE competition_id=$1", [one]);
  await call(people + pinned, scoped.cookie, 409);
  await call(people + "/export", scoped.cookie, 409, query);
  await pool.query("UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1", [scoped.id]);
  await denied(scoped.cookie, 403);
  await pool.query("UPDATE role_assignment SET revoked_at=null,expires_at=now()-interval '1 second' WHERE user_id=$1", [scoped.id]);
  await denied(scoped.cookie, 403);
  await pool.query("ALTER TABLE role_assignment RENAME TO unavailable_participation_grants");
  try { await denied(global.cookie, 503); }
  finally { await pool.query("ALTER TABLE unavailable_participation_grants RENAME TO role_assignment"); }
  const old = await apiRequest("/api/admin/analytics", { headers: { cookie: global.cookie } });
  assert.equal(old.status, 200);
  assertSecurity(old, true);
  assert.ok((await old.json()).overview);
});

test("participation HTTP blocks post-audit revocation and enforces the independent export quota", async () => {
  const { one } = await analyticsFixture();
  const path = "/api/admin/analytics/competitions/" + one + "/participants";
  const operator = async () => {
    const { cookie } = await piiOperator([{ role: "competition_admin", competitionId: one }]);
    const headers = { origin, cookie, "x-csrf-token": csrf, "content-type": "application/json" };
    const { snapshotToken } = await (await apiRequest(path, { headers })).json();
    assert.ok(snapshotToken);
    return () => apiRequest(path + "/export", { headers, method: "POST", body: JSON.stringify({ snapshotToken }) });
  };
  const download = await operator();
  await pool.query(`CREATE FUNCTION revoke_student_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.event_type='admin.participation.export' THEN
      UPDATE role_assignment SET revoked_at=now() WHERE user_id=NEW.user_id;
    END IF; RETURN NEW; END $$;
    CREATE TRIGGER revoke_receipt AFTER INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION revoke_student_receipt()`);
  try {
    const denied = await download();
    assert.equal(denied.status, 403);
    assertSecurity(denied, true);
    assert.ok(!denied.headers.has("Content-Disposition"));
  } finally { await pool.query("DROP TRIGGER revoke_receipt ON event_log; DROP FUNCTION revoke_student_receipt()"); }
  const limited = await operator();
  for (let i = 0; i < 10; i++) {
    const response = await limited();
    assert.equal(response.status, 200);
    await response.arrayBuffer();
  }
  const blocked = await limited();
  assert.equal(blocked.status, 429);
  assertSecurity(blocked, true);
  assert.ok(blocked.headers.has("Retry-After"));
  assert.ok(!blocked.headers.has("Content-Disposition"));
});

test("participation HTTP returns bounded service failures on blocked facts and recovers", async () => {
  const { one } = await analyticsFixture();
  const { cookie } = await piiOperator([{ role: "analytics_viewer" }]);
  const path = "/api/admin/analytics/competitions/" + one + "/overview";
  const read = () => apiRequest(path, { headers: { cookie } });
  const lock = await pool.connect();
  try {
    await lock.query("BEGIN");
    await lock.query("LOCK TABLE registration_participant IN ACCESS EXCLUSIVE MODE");
    const failed = await Promise.all(Array.from({ length: 5 }, read));
    for (const response of failed) {
      assert.equal(response.status, 503);
      assertSecurity(response, true);
      const body = await response.json();
      assert.ok(["ANALYTICS_BUSY", "ANALYTICS_UNAVAILABLE"].includes(body.code));
      assert.ok(!("competition" in body));
    }
  } finally {
    await lock.query("ROLLBACK");
    lock.release();
  }
  const recovered = await read();
  assert.equal(recovered.status, 200);
  assert.equal((await recovered.json()).competition.counts.participantCount, 1);
});

test("participation HTTP compares a whole authorized selection without returning student data", async () => {
  const { one, two, empty, owner, student } = await analyticsFixture();
  const viewer = await piiOperator([{role: "analytics_viewer"}]);
  const scoped = await piiOperator([{role: "competition_admin", competitionId: one}]);
  const compare = async (ids: string[], status: number, cookie = viewer.cookie) => {
    const response = await apiRequest("/api/admin/analytics/compare?ids=" + ids.join(","), { headers: { cookie } });
    assertSecurity(response, true);
    assert.equal(response.status, status);
    const text = await response.text();
    assert.doesNotMatch(text, new RegExp([owner, student.name, "participant_key", "@example.invalid"].join("|")));
    return JSON.parse(text);
  };
  const result = await compare([one, two, empty], 200);
  assert.deepEqual(result.competitions.map((c: { counts: { participantCount: number } }) => c.counts.participantCount), [1, 1, 0]);
  assert.equal(result.competitions[2].coverage.history, "partial");
  assert.equal(result.competitions[1].lifecycle.at(-1).fraction, 1);
  await compare([one, two], 403, scoped.cookie);
  await compare([one, one], 400);
  await compare(Array.from({length: 11}, () => randomUUID()), 400);
});

export { analyticsFixture, apiRequest, assertSecurity, csrf, origin, piiOperator, pool };
