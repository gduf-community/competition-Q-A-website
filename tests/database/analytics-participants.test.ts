import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { submitApplicationService, updateApplicationService, withdrawApplicationService } from "@/server/services/application-service";
import type { SubmitApplicationInput } from "@/server/repositories/application-repository";

const rawUrl = process.env.TEST_DATABASE_URL;
if (!rawUrl) throw new Error("TEST_DATABASE_URL is required; use a disposable local PostgreSQL *_test database.");
const url = new URL(rawUrl);
if (!["postgres:", "postgresql:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !/^\/[a-z0-9_]+_test$/.test(url.pathname) || url.search) {
  throw new Error("Database tests require a loopback PostgreSQL *_test database without URL options.");
}

const databaseName = `participant_${randomUUID().replaceAll("-", "")}_test`;
const setupPool = new Pool({ connectionString: rawUrl, connectionTimeoutMillis: 5000 });
url.pathname = `/${databaseName}`;
const testPool = new Pool({ connectionString: url.toString(), connectionTimeoutMillis: 5000 });
let databaseCreated = false;

before(async () => {
  await setupPool.query(`CREATE DATABASE "${databaseName}"`);
  databaseCreated = true;
  process.env.DATABASE_URL = url.toString();
  process.env.PG_SSL = "false";
  process.env.PERSONAL_DATA_ENCRYPTION_KEY = "synthetic-participant-regression-key";
  process.env.AUTH_SECRET = "synthetic-participant-regression-secret";
  const client = await testPool.connect();
  try {
    const directory = new URL("../../src/lib/db/migrations/", import.meta.url);
    const files = (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort();
    // Independently verify historical SQL replayability; the release runner now tracks each applied file.
    for (const file of [...files, ...files]) {
      await client.query("BEGIN");
      try {
        await client.query(await readFile(new URL(file, directory), "utf8"));
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Test migration failed: ${file}`, { cause: error });
      }
    }
  } finally {
    client.release();
  }
});

after(async () => {
  const globals = globalThis as typeof globalThis & { __competitionPool?: Pool; __competitionDb?: unknown };
  await globals.__competitionPool?.end();
  delete globals.__competitionPool;
  delete globals.__competitionDb;
  await testPool.end();
  try {
    if (databaseCreated) await setupPool.query(`DROP DATABASE "${databaseName}"`);
  } finally {
    await setupPool.end();
  }
});

async function query(text: string, values: unknown[] = []) {
  return testPool.query(text, values);
}

async function fixture(kind = "student"): Promise<SubmitApplicationInput> {
  const userId = randomUUID();
  const competitionId = randomUUID();
  const email = `${userId}@example.invalid`;
  await query('INSERT INTO "user" (id,name,email,student_no,college,major,grade,phone) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [userId, "账号姓名", email, "202600001", "金融学院", "金融学", "2026", "13800000000"]);
  await query('UPDATE "user" SET analytics_student_kind=$2 WHERE id=$1', [userId, kind]);
  await query(`INSERT INTO competition (id,slug,title,category,status,summary,department,registration_mode,max_team_size,sub_tracks_json)
    VALUES ($1,$2,'回归测试比赛','数学','registration_open','测试','学院','team',3,'["A","B"]')`,
    [competitionId, competitionId]);
  return {
    competitionId, applicantUserId: userId, applicantName: "请求姓名", email, studentId: "202600001",
    college: "请求学院", major: "金融学", grade: "2026", phone: "13800000000",
    mode: "team", teamName: "回归队伍", selectedSubTrack: "A",
    teamMembers: [{ name: "队员", studentId: "202600002", college: "金融学院", major: "金融学", grade: "2026", phone: "13800000001", email: "member@example.invalid" }],
    advisors: [{ name: "指导老师", college: "金融学院", major: "金融学", phone: "13800000002", email: "advisor@example.invalid" }],
  };
}

test("participant identities exclude staff, legacy accounts and self-reported lookalikes", async () => {
  for (const kind of ["student", "teacher", "unknown", "test"]) {
    const input = await fixture(kind);
    input.teamMembers![0].name = "账号姓名";
    const application = await submitApplicationService(input, { id: input.applicantUserId });
    const { rows } = await query(`SELECT p.*,v.created_at AS revision_time FROM registration_participant p
      JOIN registration_revision v ON v.id=p.revision_id JOIN registration r ON r.id=p.registration_id
      WHERE r.registration_no=$1 ORDER BY p.source_slot`, [application.id]);
    assert.equal(rows.length, 2, "server-proven leader occurs once and advisor is excluded");
    assert.deepEqual(rows.map(row => row.member_role), ["leader", "member"]);
    assert.equal(rows[0].participant_key, kind === "student" ? "user:" + input.applicantUserId : null);
    assert.equal(rows[1].participant_key, null);
    assert.equal(rows[1].identity_trust, "unresolved");
    assert.deepEqual(Object.keys(rows[1].academic_snapshot_json).sort(), ["college", "grade", "major"]);
    assert.equal(rows[0].submitted_at.getTime(), rows[0].revision_time.getTime());
    await assert.rejects(query("UPDATE registration_participant SET identity_trust='verified' WHERE id=$1", [rows[1].id]), /identity_check/);
  }
});

test("participant corrections require independent evidence and retain old revisions, audit and current membership", async () => {
  const input = await fixture();
  const actor = { id: input.applicantUserId };
  const application = await submitApplicationService(input, actor);
  await submitApplicationService({ ...input, selectedSubTrack: "B" }, actor);
  const { rows: [old] } = await query(`SELECT p.id,p.registration_id FROM registration_participant p JOIN registration r ON p.registration_id=r.id
    WHERE r.registration_no=$1 AND p.member_role='member'`, [application.id]);
  const command = "SELECT correct_analytics_participant($1,$2,$3,$4,$5,$6,'synthetic-school-proof','synthetic correction') AS version";
  const schoolKey = randomUUID(), requestId = randomUUID();
  const values = [requestId, old.id, actor.id, 1, null, schoolKey];
  await assert.rejects(query(command, values), /denied/);
  await query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES($1,'super_admin','global')", [actor.id]);
  assert.equal((await query(command, values)).rows[0].version, 2);
  assert.equal((await query(command, values)).rows[0].version, 2);
  await assert.rejects(query(command, [requestId, old.id, actor.id, 1, null, randomUUID()]), /request conflict/);
  await assert.rejects(query(command, [randomUUID(), old.id, actor.id, 1, null, randomUUID()]), /version or role conflict/);
  await assert.rejects(query("UPDATE registration_participant_identity_change SET reason='changed' WHERE id=$1", [requestId]), /immutable/);
  await withdrawApplicationService(application.id, undefined, actor);
  await updateApplicationService(application.id, { ...input, teamMembers: [{ ...input.teamMembers![0], name: "替换队员" }] }, actor);
  const { rows: [current] } = await query("SELECT * FROM registration_participant WHERE registration_id=$1 AND member_role='member' AND revision_no=2", [old.registration_id]);
  assert.equal(current.identity_trust, "unresolved", "a slot number is not identity evidence");
  const student = await fixture();
  await query(command, [randomUUID(), current.id, actor.id, 1, student.applicantUserId, null]);
  const counts = await query(`SELECT count(DISTINCT p.participant_key)::int AS historical,
    count(DISTINCT p.participant_key) FILTER(WHERE r.revision_no=p.revision_no)::int AS current
    FROM registration_participant p JOIN registration r ON r.id=p.registration_id WHERE r.competition_id=$1`, [input.competitionId]);
  assert.deepEqual(counts.rows[0], { historical: 3, current: 2 });
  const dry = (await query("SELECT * FROM backfill_analytics_participants()")).rows[0];
  assert.equal(dry.inserted_rows, 0);
  assert.ok(dry.changed_rows >= 2, "report manual differences instead of replacing them");
  assert.equal((await query("SELECT * FROM backfill_analytics_participants(NULL,1000,true)")).rows[0].inserted_rows, 0);
  await query(command, [randomUUID(), current.id, actor.id, 2, null, null]);
  assert.deepEqual((await query("SELECT identity_trust,participant_key FROM registration_participant WHERE id=$1", [current.id])).rows[0],
    { identity_trust: "conflict", participant_key: null });
});

test("legacy backfill previews read-only, resumes one revision at a time and never changes registration state", async () => {
  const input = await fixture();
  const application = await submitApplicationService(input, { id: input.applicantUserId });
  const client = await testPool.connect();
  try {
    await client.query("BEGIN");
    await client.query("ALTER TABLE registration_revision DISABLE TRIGGER registration_revision_participants");
    await client.query(`INSERT INTO registration_revision(registration_id,revision_no,action_type,team_snapshot_json,form_version_id,created_by)
      SELECT id,2,'resubmit','[{"isLeader":true},{"memberRole":"advisor"}]'::jsonb,form_version_id,applicant_user_id
      FROM registration WHERE registration_no=$1`, [application.id]);
    await client.query("ALTER TABLE registration_revision ENABLE TRIGGER registration_revision_participants");
    await client.query("COMMIT");
    await client.query("BEGIN READ ONLY");
    const preview = (await client.query("SELECT * FROM backfill_analytics_participants()")).rows[0];
    await client.query("COMMIT");
    assert.equal(preview.missing_rows, 3);
    assert.equal(preview.inserted_rows, 0);
    let checkpoint: string | null = null, inserted = 0;
    for (let index = 0; index <= preview.revisions; index++) {
      const { rows } = await query("SELECT * FROM backfill_analytics_participants($1,1,true)", [checkpoint]);
      inserted += rows[0].inserted_rows;
      if (!rows[0].checkpoint) break;
      assert.notEqual(rows[0].checkpoint, checkpoint);
      checkpoint = rows[0].checkpoint;
    }
    assert.equal(inserted, 3);
    assert.equal((await query("SELECT * FROM backfill_analytics_participants(NULL,200,true)")).rows[0].missing_rows, 0);
    await assert.rejects(query("SELECT * FROM backfill_analytics_participants(NULL,1001,true)"), /batch/);
    const { rows } = await query(`SELECT p.identity_trust, p.participant_key, r.status, r.revision_no
      FROM registration_participant p JOIN registration r ON r.id=p.registration_id WHERE r.registration_no=$1 AND p.revision_no=2`, [application.id]);
    assert.ok(rows.every(row => row.status === "submitted" && row.revision_no === 1 && row.identity_trust === "unresolved" && !row.participant_key));
    assert.equal(rows.length, 3);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});

test("failed participant projection rolls back the registration and its revision", async () => {
  const input = await fixture();
  await query("CREATE FUNCTION fail_projection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'projection unavailable'; END $$");
  await query("CREATE TRIGGER fail_projection BEFORE INSERT ON registration_participant FOR EACH ROW EXECUTE FUNCTION fail_projection()");
  try {
    await assert.rejects(submitApplicationService(input, { id: input.applicantUserId }));
    assert.equal((await query("SELECT count(*)::int AS n FROM registration WHERE competition_id=$1", [input.competitionId])).rows[0].n, 0);
  } finally {
    await query("DROP TRIGGER fail_projection ON registration_participant");
    await query("DROP FUNCTION fail_projection()");
  }
});

test("removing the source unlinks the archived evidence and deleting the account leaves no live key", async () => {
  const input = await fixture();
  const application = await submitApplicationService(input, { id: input.applicantUserId });
  const { rows: [row] } = await query(`SELECT p.id FROM registration_participant p JOIN registration r ON r.id=p.registration_id
    WHERE r.registration_no=$1 AND p.source_slot='applicant'`, [application.id]);
  await query("DELETE FROM registration WHERE registration_no=$1", [application.id]);
  await query('DELETE FROM "user" WHERE id=$1', [input.applicantUserId]);
  const archived = await query("SELECT registration_id,revision_id,user_id,participant_key,identity_trust FROM registration_participant WHERE id=$1", [row.id]);
  assert.deepEqual(archived.rows[0], { registration_id: null, revision_id: null, user_id: null, participant_key: null, identity_trust: "unresolved" });
});
