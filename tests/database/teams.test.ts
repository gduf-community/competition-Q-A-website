import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { createTeam, commandTeam, reviewTeamApplication, teamDetail, listTeams, myTeams, teamCompetitionOptions, listTeamApplications, expireTeamApplicationsForCompetition } from "@/server/repositories/team-repository";
import type { SessionUser } from "@/lib/auth/session";
import { resolveCurrentSessionUser } from "@/lib/auth/operator-session";
import { TeamError } from "@/lib/team-policy";
import { listTeamNotifications } from "@/server/services/team-notification-service";

const rawUrl = process.env.TEST_DATABASE_URL;
if (!rawUrl) throw new Error("TEST_DATABASE_URL must name a disposable loopback *_test database.");
const url = new URL(rawUrl);
if (!["postgres:", "postgresql:"].includes(url.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !/^\/[a-z0-9_]+_test$/.test(url.pathname) || url.search) throw new Error("Unsafe team test database.");
const databaseName = "teams_" + randomUUID().replaceAll("-", "") + "_test";
const setup = new Pool({ connectionString: rawUrl });
url.pathname = "/" + databaseName;
const pool = new Pool({ connectionString: url.toString() });
let created = false;
before(async () => {
  await setup.query('CREATE DATABASE "' + databaseName + '"'); created = true;
  process.env.DATABASE_URL = url.toString(); process.env.PG_SSL = "false"; process.env.APP_DATA_MODE = "database";
  process.env.TEAM_ENROLLMENT_ENABLED = "true"; process.env.PERSONAL_DATA_ENCRYPTION_KEY = "synthetic-team-test-key";
  const directory = new URL("../../src/lib/db/migrations/", import.meta.url);
  const files = (await readdir(directory)).filter(file => file.endsWith(".sql")).sort();
  const connection = await pool.connect();
  try {
    for (const file of [...files, ...files]) {
      await connection.query("BEGIN");
      try { await connection.query(await readFile(new URL(file, directory), "utf8")); await connection.query("COMMIT"); }
      catch (error) { await connection.query("ROLLBACK"); throw new Error("Migration " + file, { cause: error }); }
    }
  } finally { connection.release(); }
});
after(async () => {
  const globals = globalThis as typeof globalThis & { __competitionPool?: Pool; __competitionDb?: unknown };
  await globals.__competitionPool?.end(); delete globals.__competitionPool; delete globals.__competitionDb;
  await pool.end();
  try { if (created) await setup.query('DROP DATABASE "' + databaseName + '"'); } finally { await setup.end(); }
});
async function user(name = "合成学生") {
  const id = randomUUID();
  await pool.query(`INSERT INTO "user"(id,name,email,student_no,college,major,grade,phone)
    VALUES($1,$2,$3,$4,'合成学院','数学','2026','13800001000')`, [id, name, id + "@example.invalid", id.replaceAll("-", "").slice(0, 9)]);
  return (await resolveCurrentSessionUser(id))!;
}
function context(actor: SessionUser, key = randomUUID()) { return { actor, idempotencyKey: key, requestId: randomUUID() }; }
async function fixture(capacity = 2) {
  const competitionId = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status,registration_mode,max_team_size,registration_start_at,registration_end_at) VALUES($1::uuid,$1::text,'合成竞赛','测试','测试','测试','registration_open','team',100,now()-interval '1 day',now()+interval '1 day')", [competitionId]);
  process.env.TEAM_ENROLLMENT_COMPETITION_IDS = (process.env.TEAM_ENROLLMENT_COMPETITION_IDS ?? "") + "," + competitionId;
  const captain = await user("合成队长");
  const admin = await user("合成管理员");
  const grantId = randomUUID();
  await pool.query("INSERT INTO role_assignment(id,user_id,role,scope_type,competition_id) VALUES($1,$2,'competition_admin','competition',$3)", [grantId, admin.id, competitionId]);
  const freshAdmin = (await resolveCurrentSessionUser(admin.id!))!;
  const body = { competitionId, name: "合成队伍", description: "测试", recruitmentText: "测试", capacity };
  const team = await createTeam(body, context(captain));
  return { competitionId, captain, admin: freshAdmin, grantId, team, body };
}
async function apply(f: Awaited<ReturnType<typeof fixture>>, applicant = undefined as SessionUser | undefined) {
  const actor = applicant ?? await user();
  const application = await commandTeam(f.team.teamId, "join", { expectedVersion: 1, message: "合成申请" }, context(actor));
  return { actor, application };
}
async function leaderApprove(f: Awaited<ReturnType<typeof fixture>>, id: string) {
  return reviewTeamApplication(id, "leader", { expectedVersion: 1, action: "approve" }, context(f.captain));
}
function code(expected: string) { return (error: unknown) => error instanceof TeamError && error.code === expected; }

test("create and join replay twenty times have one durable effect and mismatched content conflicts", async () => {
  const f = await fixture();
  const actor = await user();
  const key = randomUUID();
  const body = { expectedVersion: 1, message: "同一说明" };
  const values = await Promise.all(Array.from({ length: 20 }, () => commandTeam(f.team.teamId, "join", body, context(actor, key))));
  assert.equal(new Set(values.map(value => value.applicationId)).size, 1);
  assert.equal((await pool.query("SELECT count(*)::int n FROM team_join_application WHERE team_id=$1", [f.team.teamId])).rows[0].n, 1);
  await assert.rejects(commandTeam(f.team.teamId, "join", { ...body, message: "不同" }, context(actor, key)), code("IDEMPOTENCY_CONFLICT"));
  const creations = await Promise.allSettled(Array.from({ length: 20 }, () => createTeam(f.body, context(actor))));
  assert.equal(creations.filter(value => value.status === "fulfilled").length, 0); // Pending applicant cannot bypass by becoming a captain.
  const fresh = await user();
  const createdTeams = await Promise.allSettled(Array.from({ length: 20 }, () => createTeam(f.body, context(fresh))));
  assert.equal(createdTeams.filter(value => value.status === "fulfilled").length, 1);
});
test("twenty approvals for one final seat create exactly one confirmed member", async () => {
  const f = await fixture(2);
  const candidates = await Promise.all(Array.from({ length: 20 }, () => apply(f)));
  assert.equal((await pool.query("SELECT count(*)::int n FROM team_membership WHERE team_id=$1 AND status='active'", [f.team.teamId])).rows[0].n, 1);
  const results = await Promise.allSettled(candidates.map(value => reviewTeamApplication(value.application.applicationId!, "leader", { expectedVersion: 1, action: "approve" }, context(f.captain))));
  assert.equal(results.filter(value => value.status === "fulfilled").length, 1);
  assert.equal((await pool.query("SELECT count(*)::int n FROM team_membership WHERE team_id=$1 AND status='active'", [f.team.teamId])).rows[0].n, 2);
  assert.equal((await pool.query("SELECT count(*)::int n FROM team_join_application WHERE team_id=$1 AND status='approved'", [f.team.teamId])).rows[0].n, 1);
  assert.equal((await pool.query("SELECT count(*)::int n FROM team_action_log WHERE team_id=$1 AND action='leader_approve'", [f.team.teamId])).rows[0].n, 1);
});
test("twenty retries of one captain decision produce a single membership, log and applicant notification", async () => {
  const f = await fixture();
  const candidate = await apply(f);
  const id = candidate.application.applicationId!;
  const key = randomUUID();
  const retries = await Promise.all(Array.from({ length: 20 }, () =>
    reviewTeamApplication(id, "leader", { expectedVersion: 1, action: "approve" }, context(f.captain, key))));
  assert.ok(retries[0].membershipId);
  for (const receipt of retries) assert.deepEqual(receipt, retries[0]);
  const effects = await pool.query(`SELECT
    (SELECT count(*)::int FROM team_membership WHERE origin_application_id=$1) AS memberships,
    (SELECT count(*)::int FROM team_action_log WHERE application_id=$1 AND action='leader_approve') AS approvals,
    (SELECT count(*)::int FROM team_notification_outbox WHERE application_id=$1 AND user_id=$2 AND event_type='team.application.approved') AS notices`,
    [id, candidate.actor.id]);
  assert.deepEqual(effects.rows, [{ memberships: 1, approvals: 1, notices: 1 }]);
});

test("cancel and final approval race produces one terminal effect", async () => {
  const f = await fixture();
  const value = await apply(f);
  const results = await Promise.allSettled([
    reviewTeamApplication(value.application.applicationId!, "cancel", { expectedVersion: 1 }, context(value.actor)),
    reviewTeamApplication(value.application.applicationId!, "leader", { expectedVersion: 1, action: "approve" }, context(f.captain)),
  ]);
  assert.equal(results.filter(value => value.status === "fulfilled").length, 1);
  const row = (await pool.query("SELECT status FROM team_join_application WHERE id=$1", [value.application.applicationId])).rows[0];
  assert.ok(["approved", "cancelled"].includes(row.status));
  assert.equal((await pool.query("SELECT count(*)::int n FROM team_membership WHERE origin_application_id=$1", [value.application.applicationId])).rows[0].n, row.status === "approved" ? 1 : 0);
});
test("only the current captain can review and read the full team queue", async () => {
  const f = await fixture(3); const other = await fixture(); const value = await apply(f);
  const id = value.application.applicationId!;
  const approve = { expectedVersion: 1, action: "approve" };
  for (const actor of [other.captain, f.admin, other.admin, value.actor]) {
    await assert.rejects(reviewTeamApplication(id, "leader", approve, context(actor)), code("FORBIDDEN"));
    await assert.rejects(listTeamApplications(actor, { role: "leader", teamId: f.team.teamId, page: 1 }), code("FORBIDDEN"));
  }
  const key = randomUUID();
  const decision = await reviewTeamApplication(id, "leader", approve, context(f.captain, key));
  assert.equal(decision.status, "approved");
  assert.ok(decision.membershipId);
  const adminDetail = await teamDetail(f.team.teamId, f.admin);
  assert.deepEqual([adminDetail.members, adminDetail.applications, adminDetail.logs], [[], [], []]);
  await pool.query('UPDATE "user" SET status=$2 WHERE id=$1', [f.captain.id, "disabled"]);
  await assert.rejects(reviewTeamApplication(id, "leader", approve, context(f.captain, key)), code("FORBIDDEN"));
});
test("legacy pending second reviews return to the captain without automatically adding anyone", async () => {
  const f = await fixture(3);
  for (const action of ["reject", "approve"]) {
    const value = await commandTeam(f.team.teamId, "join", { expectedVersion: 1, message: "旧申请" }, context(await user()));
    await pool.query("UPDATE team_join_application SET status='pending_admin_review',version=2 WHERE id=$1", [value.applicationId]);
    const result = await reviewTeamApplication(value.applicationId!, "leader", { expectedVersion: 2, action, reason: "队长决定" }, context(f.captain));
    assert.equal(result.status, action === "approve" ? "approved" : "rejected_by_leader");
    assert.equal(Boolean(result.membershipId), action === "approve");
  }
});
test("rejected attempts stay immutable and ordinary members cannot read another applicant review", async () => {
  const f = await fixture(3);
  const first = await apply(f);
  await reviewTeamApplication(first.application.applicationId!, "leader", { expectedVersion: 1, action: "reject", reason: "只给申请人的原因" }, context(f.captain));
  const rejected = await teamDetail(f.team.teamId, first.actor);
  assert.deepEqual(rejected.applications, []);
  assert.deepEqual(rejected.logs, []);
  assert.deepEqual((await listTeamNotifications(first.actor.id!)).map(item => item.status), ["rejected_by_leader"]);
  assert.deepEqual(await listTeamNotifications(f.captain.id!), []);
  assert.equal((await pool.query("SELECT reason FROM team_action_log WHERE application_id=$1 AND action='leader_reject'", [first.application.applicationId])).rows[0].reason, "只给申请人的原因");
  const second = await apply(f, first.actor);
  assert.notEqual(second.application.applicationId, first.application.applicationId);
  assert.deepEqual((await pool.query("SELECT attempt_no,status FROM team_join_application WHERE applicant_user_id=$1 ORDER BY attempt_no", [first.actor.id])).rows, [{ attempt_no: 1, status: "rejected_by_leader" }, { attempt_no: 2, status: "pending_leader_review" }]);
  const accepted = await apply(f); await leaderApprove(f, accepted.application.applicationId!);
  assert.deepEqual(await listTeamNotifications(first.actor.id!), []);
  assert.deepEqual((await listTeamNotifications(f.captain.id!)).map(item => item.applicationId), [second.application.applicationId]);
  assert.deepEqual((await listTeamNotifications(accepted.actor.id!)).map(item => item.status), ["approved"]);
  for (const actor of [f.captain, first.actor, accepted.actor]) {
    const detail = await teamDetail(f.team.teamId, actor);
    const expected = actor === accepted.actor ? [] : [second.application.applicationId];
    assert.deepEqual(detail.logs, []);
    assert.deepEqual(detail.applications.map(item => item.id), expected);
    assert.ok(!JSON.stringify(detail).includes("只给申请人的原因"));
    const role = actor === f.captain ? "leader" : "applicant";
    const queue = await listTeamApplications(actor, { role, page: 1 });
    assert.equal(queue.total, expected.length);
    assert.deepEqual(queue.items.map(item => item.id), expected);
    assert.equal((await listTeamApplications(actor, { role, page: 1, status: "rejected_by_leader" })).total, 0);
  }
  const anonymous: SessionUser = { name: "访客", role: "student_user", roles: ["student_user"], scopedCompetitionIds: [], scopedClubSlugs: [], source: "anonymous" };
  const publicDetail = await teamDetail(f.team.teamId, anonymous);
  assert.deepEqual(publicDetail.members, []); assert.deepEqual(publicDetail.applications, []); assert.deepEqual(publicDetail.logs, []);
});
test("log or outbox failure rolls back the complete approval", async () => {
  const f = await fixture(); const value = await apply(f);
  await pool.query("CREATE OR REPLACE FUNCTION fail_team_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END $$; CREATE TRIGGER synthetic_fail BEFORE INSERT ON team_notification_outbox FOR EACH ROW EXECUTE FUNCTION fail_team_outbox()");
  try { await assert.rejects(reviewTeamApplication(value.application.applicationId!, "leader", { expectedVersion: 1, action: "approve" }, context(f.captain))); }
  finally { await pool.query("DROP TRIGGER synthetic_fail ON team_notification_outbox; DROP FUNCTION fail_team_outbox()"); }
  assert.equal((await pool.query("SELECT status FROM team_join_application WHERE id=$1", [value.application.applicationId])).rows[0].status, "pending_leader_review");
  assert.equal((await pool.query("SELECT count(*)::int n FROM team_membership WHERE origin_application_id=$1", [value.application.applicationId])).rows[0].n, 0);
  assert.equal((await pool.query("SELECT count(*)::int n FROM team_action_log WHERE application_id=$1 AND action='leader_approve'", [value.application.applicationId])).rows[0].n, 0);
});
test("waiting on team lock cannot approve after hard cutoff and captain cannot leave", async () => {
  const f = await fixture(); const value = await apply(f);
  await assert.rejects(commandTeam(f.team.teamId, "leave", { expectedVersion: 1 }, context(f.captain)), code("CAPTAIN_TRANSFER_REQUIRED"));
  await pool.query("UPDATE competition SET registration_end_at=clock_timestamp()+interval '0.8 seconds' WHERE id=$1", [f.competitionId]);
  const holder = await pool.connect();
  try {
    await holder.query("BEGIN"); await holder.query("SELECT id FROM competition_team WHERE id=$1 FOR UPDATE", [f.team.teamId]);
    const pending = reviewTeamApplication(value.application.applicationId!, "leader", { expectedVersion: 1, action: "approve" }, context(f.captain));
    await holder.query("SELECT pg_sleep(1.0)"); await holder.query("COMMIT");
    await assert.rejects(pending, code("REGISTRATION_CLOSED"));
  } finally { await holder.query("ROLLBACK"); holder.release(); }
  assert.equal((await pool.query("SELECT count(*)::int n FROM team_membership WHERE origin_application_id=$1", [value.application.applicationId])).rows[0].n, 0);
});
test("captain decisions recheck the original session deadline after the team lock", async () => {
  const f = await fixture();
  const { application } = await apply(f);
  const holder = await pool.connect();
  try {
    await holder.query("BEGIN");
    await holder.query("SELECT id FROM competition_team WHERE id=$1 FOR UPDATE", [f.team.teamId]);
    const actor = { ...f.captain, sessionExpiresAt: Date.now() + 700 };
    const decision = reviewTeamApplication(application.applicationId!, "leader", { expectedVersion: 1, action: "approve" }, context(actor));
    const outcome = Promise.allSettled([decision]);
    await holder.query("SELECT pg_sleep(0.85)");
    await holder.query("COMMIT");
    const [result] = await outcome;
    assert.ok(result.status === "rejected" && code("FORBIDDEN")(result.reason));
  } finally { await holder.query("ROLLBACK"); holder.release(); }
  assert.equal((await pool.query("SELECT status FROM team_join_application WHERE id=$1", [application.applicationId])).rows[0].status, "pending_leader_review");
  assert.equal((await pool.query("SELECT 1 FROM team_membership WHERE origin_application_id=$1", [application.applicationId])).rowCount, 0);
});

test("inactive applicants cannot join but their pending requests can be rejected or expired", async () => {
  const f = await fixture();
  const first = await apply(f), second = await apply(f), active = await apply(f);
  await pool.query('UPDATE "user" SET status=$1 WHERE id IN ($2,$3)', ["disabled", first.actor.id, second.actor.id]);
  await assert.rejects(leaderApprove(f, first.application.applicationId!), code("FORBIDDEN"));
  const rejected = await reviewTeamApplication(first.application.applicationId!, "leader",
    { expectedVersion: 1, action: "reject", reason: "资料无效" }, context(f.captain));
  assert.equal(rejected.status, "rejected_by_leader");
  await pool.query("UPDATE competition SET registration_end_at=now()-interval '1 second' WHERE id=$1", [f.competitionId]);
  const result = await expireTeamApplicationsForCompetition(f.competitionId, context(f.admin));
  assert.deepEqual(result.expired.sort(), [second.application.applicationId, active.application.applicationId].sort());
});

test("database rejects capacity and approved-without-membership; team log is append only", async () => {
  const f = await fixture(2); const value = await apply(f);
  await assert.rejects(pool.query("UPDATE team_join_application SET status='approved' WHERE id=$1", [value.application.applicationId]));
  await assert.rejects(pool.query("UPDATE team_action_log SET reason='changed' WHERE team_id=$1", [f.team.teamId]));
  await assert.rejects(pool.query("DELETE FROM team_action_log WHERE team_id=$1", [f.team.teamId]));
});

test("same applicant with different command keys has at most one pending application in a scope", async () => {
  const f = await fixture(); const applicant = await user();
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => commandTeam(f.team.teamId, "join", { expectedVersion: 1, message: "同一人并发申请" }, context(applicant))));
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal((await pool.query("SELECT count(*)::int n FROM team_join_application WHERE scope_key=$1 AND applicant_user_id=$2 AND status IN ('pending_leader_review','pending_admin_review')", [f.competitionId + ":", applicant.id])).rows[0].n, 1);
});
test("dissolve and final approval serialize to either expired empty team or a confirmed member", async () => {
  const f = await fixture(); const value = await apply(f);
  const results = await Promise.allSettled([
    commandTeam(f.team.teamId, "dissolve", { expectedVersion: 1 }, context(f.captain)),
    reviewTeamApplication(value.application.applicationId!, "leader", { expectedVersion: 1, action: "approve" }, context(f.captain)),
  ]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const team = (await pool.query("SELECT status FROM competition_team WHERE id=$1", [f.team.teamId])).rows[0];
  const application = (await pool.query("SELECT status FROM team_join_application WHERE id=$1", [value.application.applicationId])).rows[0];
  const members = (await pool.query("SELECT count(*)::int n FROM team_membership WHERE team_id=$1 AND status='active'", [f.team.teamId])).rows[0].n;
  if (team.status === "dissolved") { assert.equal(application.status, "expired"); assert.equal(members, 0); }
  else { assert.equal(application.status, "approved"); assert.equal(members, 2); }
});
test("subtracks remain independent while one scope keeps one confirmed membership", async () => {
  const f = await fixture();
  await pool.query("UPDATE competition SET sub_tracks_json=$2 WHERE id=$1", [f.competitionId, JSON.stringify(["A", "B"])]);
  const captain = await user();
  const bodies = ["A", "B"].map(selectedSubTrack => ({ ...f.body, selectedSubTrack }));
  const teams = await Promise.all(bodies.map(body => createTeam(body, context(captain))));
  assert.equal(teams.length, 2);
  const student = await user();
  const requests = await Promise.all(teams.map(team => commandTeam(team.teamId, "join", { expectedVersion: 1, message: "分赛道申请" }, context(student))));
  for (let index = 0; index < requests.length; index++) {
    await reviewTeamApplication(requests[index].applicationId!, "leader", { expectedVersion: 1, action: "approve" }, context(captain));
  }
  assert.equal((await pool.query("SELECT count(*)::int n FROM team_membership WHERE user_id=$1 AND status='active'", [student.id])).rows[0].n, 2);
});
test("leave keeps approval history and permits a new attempt only while mutable", async () => {
  const f = await fixture(3); const value = await apply(f);
  await leaderApprove(f, value.application.applicationId!);
  const left = await commandTeam(f.team.teamId, "leave", { expectedVersion: 2 }, context(value.actor));
  assert.equal(left.teamVersion, 3);
  assert.deepEqual(await listTeamNotifications(value.actor.id!), []);
  assert.equal((await pool.query("SELECT status FROM team_join_application WHERE id=$1", [value.application.applicationId])).rows[0].status, "approved");
  assert.equal((await pool.query("SELECT status FROM team_membership WHERE origin_application_id=$1", [value.application.applicationId])).rows[0].status, "left");
  const again = await commandTeam(f.team.teamId, "join", { expectedVersion: 3, message: "重新申请" }, context(value.actor));
  assert.notEqual(again.applicationId, value.application.applicationId);
  await pool.query("UPDATE competition_team SET status='frozen' WHERE id=$1", [f.team.teamId]);
  await assert.rejects(commandTeam(f.team.teamId, "leave", { expectedVersion: 3 }, context(value.actor)), code("TEAM_FROZEN"));
});
test("explicit cutoff cleanup requires current scoped actor, expires pending and records reason and grant", async () => {
  const f = await fixture(); const value = await apply(f);
  await assert.rejects(expireTeamApplicationsForCompetition(f.competitionId, context(f.admin)), code("STATE_CONFLICT"));
  await pool.query("UPDATE competition SET registration_end_at=clock_timestamp()-interval '1 second' WHERE id=$1", [f.competitionId]);
  const expired = await expireTeamApplicationsForCompetition(f.competitionId, context(f.admin));
  assert.deepEqual(expired.expired, [value.application.applicationId]);
  const log = (await pool.query("SELECT effective_grant_id,reason FROM team_action_log WHERE application_id=$1 AND action='expire'", [value.application.applicationId])).rows[0];
  assert.equal(log.effective_grant_id, f.grantId); assert.match(log.reason, /team-v2/);
  assert.equal((await pool.query("SELECT status FROM team_join_application WHERE id=$1", [value.application.applicationId])).rows[0].status, "expired");
});
test("disabling enrollment preserves public/private reads while every new write fails closed", async () => {
  const f = await fixture(); const value = await apply(f);
  process.env.TEAM_ENROLLMENT_ENABLED = "false";
  try {
    assert.equal((await teamDetail(f.team.teamId, f.captain)).team.id, f.team.teamId);
    assert.equal((await teamDetail(f.team.teamId, f.captain)).enabled, false);
    assert.equal((await listTeams({ page: 1 })).total, 0);
    await assert.rejects(createTeam(f.body, context(await user())), code("SERVICE_UNAVAILABLE"));
    await assert.rejects(commandTeam(f.team.teamId, "join", { expectedVersion: 1, message: "" }, context(await user())), code("SERVICE_UNAVAILABLE"));
    await assert.rejects(commandTeam(f.team.teamId, "dissolve", { expectedVersion: 1 }, context(f.captain)), code("SERVICE_UNAVAILABLE"));
    await assert.rejects(reviewTeamApplication(value.application.applicationId!, "cancel", { expectedVersion: 1 }, context(value.actor)), code("SERVICE_UNAVAILABLE"));
    await assert.rejects(reviewTeamApplication(value.application.applicationId!, "leader", { expectedVersion: 1, action: "approve" }, context(f.captain)), code("SERVICE_UNAVAILABLE"));
  } finally { process.env.TEAM_ENROLLMENT_ENABLED = "true"; }
});


test("cutoff housekeeping CLI defaults to read only and applies only for explicit current actor", async () => {
  const f = await fixture(); const value = await apply(f);
  const args = ["--import", "tsx", "scripts/expire-team-applications.ts", "--competition-id", f.competitionId, "--actor-id", f.admin.id!];
  const dry = spawnSync(process.execPath, args, { encoding: "utf8", env: { ...process.env } });
  assert.equal(dry.status, 0, dry.stderr);
  assert.deepEqual(JSON.parse(dry.stdout).dryRun, true);
  assert.equal(JSON.parse(dry.stdout).pending, 1);
  const before = spawnSync(process.execPath, [...args, "--apply"], { encoding: "utf8", env: { ...process.env } });
  assert.equal(before.status, 1);
  assert.equal((await pool.query("SELECT status FROM team_join_application WHERE id=$1", [value.application.applicationId])).rows[0].status, "pending_leader_review");
  await pool.query("UPDATE competition SET registration_end_at=clock_timestamp()-interval '1 second' WHERE id=$1", [f.competitionId]);
  const applied = spawnSync(process.execPath, [...args, "--apply"], { encoding: "utf8", env: { ...process.env } });
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(JSON.parse(applied.stdout).expired, 1);
  assert.equal((await pool.query("SELECT status FROM team_join_application WHERE id=$1", [value.application.applicationId])).rows[0].status, "expired");
});

test("a captain disabled while waiting on team lock cannot use its earlier session snapshot", async () => {
  const f = await fixture(); const value = await apply(f);
  const holder = await pool.connect();
  try {
    await holder.query("BEGIN"); await holder.query("SELECT id FROM competition_team WHERE id=$1 FOR UPDATE", [f.team.teamId]);
    const pending = reviewTeamApplication(value.application.applicationId!, "leader", { expectedVersion: 1, action: "approve" }, context(f.captain)).then(
      () => null, error => error,
    );
    await pool.query('UPDATE "user" SET status=$2 WHERE id=$1', [f.captain.id, "disabled"]);
    await holder.query("COMMIT");
    const result = await pending;
    assert.equal(result instanceof TeamError && result.code, "FORBIDDEN");
  } finally { await holder.query("ROLLBACK"); holder.release(); }
  assert.equal((await pool.query("SELECT count(*)::int n FROM team_membership WHERE origin_application_id=$1", [value.application.applicationId])).rows[0].n, 0);
});

test("twenty identical create commands return one team and append one create log", async () => {
  const f = await fixture(); const captain = await user(); const key = randomUUID();
  const results = await Promise.all(Array.from({ length: 20 }, () => createTeam(f.body, context(captain, key))));
  const ids = [...new Set(results.map(result => result.teamId))];
  assert.equal(ids.length, 1);
  assert.equal((await pool.query("SELECT count(*)::int n FROM competition_team WHERE competition_id=$1 AND captain_user_id=$2", [f.competitionId, captain.id])).rows[0].n, 1);
  assert.equal((await pool.query("SELECT count(*)::int n FROM team_action_log WHERE team_id=$1 AND action='team.create'", ids)).rows[0].n, 1);
});

test("team creation rejects individual mode, unopened or expired windows, unknown tracks and excess capacity", async () => {
  const f = await fixture(); const actor = await user();
  await pool.query("UPDATE competition SET registration_mode='individual' WHERE id=$1", [f.competitionId]);
  await assert.rejects(createTeam(f.body, context(actor)), code("MODE_UNSUPPORTED"));
  await pool.query("UPDATE competition SET registration_mode='team',status='upcoming' WHERE id=$1", [f.competitionId]);
  await assert.rejects(createTeam(f.body, context(actor)), code("REGISTRATION_CLOSED"));
  await pool.query("UPDATE competition SET status='registration_open',registration_start_at=clock_timestamp()+interval '1 day' WHERE id=$1", [f.competitionId]);
  await assert.rejects(createTeam(f.body, context(actor)), code("REGISTRATION_CLOSED"));
  await pool.query("UPDATE competition SET registration_start_at=clock_timestamp()-interval '2 days',registration_end_at=clock_timestamp()-interval '1 day' WHERE id=$1", [f.competitionId]);
  await assert.rejects(createTeam(f.body, context(actor)), code("REGISTRATION_CLOSED"));
  await pool.query("UPDATE competition SET registration_end_at=clock_timestamp()+interval '1 day',sub_tracks_json=$2,max_team_size=2 WHERE id=$1", [f.competitionId, JSON.stringify(["A"])]);
  await assert.rejects(createTeam({ ...f.body, selectedSubTrack: "unknown" }, context(actor)), code("INVALID_SUB_TRACK"));
  await assert.rejects(createTeam({ ...f.body, selectedSubTrack: "A", capacity: 3 }, context(actor)), code("INVALID_CAPACITY"));
  await assert.rejects(commandTeam(f.team.teamId, "update", {
    expectedVersion: 1, name: "他人不能编辑", description: "", recruitmentText: "", capacity: 2,
  }, context(actor)), code("FORBIDDEN"));
  assert.equal((await pool.query("SELECT count(*)::int n FROM competition_team WHERE competition_id=$1", [f.competitionId])).rows[0].n, 1);
  assert.equal((await pool.query("SELECT name,version FROM competition_team WHERE id=$1", [f.team.teamId])).rows[0].name, f.body.name);
});

test("creating and resizing a team respect the same competition limits without rewriting saved capacity", async () => {
  const f = await fixture(4);
  const { name, description, recruitmentText } = f.body;
  const update = { expectedVersion: 1, name, description, recruitmentText, capacity: 2 };
  await pool.query("UPDATE competition SET min_team_size=3,max_team_size=5 WHERE id=$1", [f.competitionId]);
  const other = context(await user());
  await assert.rejects(createTeam({ ...f.body, capacity: 2 }, other), code("INVALID_CAPACITY"));
  await assert.rejects(commandTeam(f.team.teamId, "update", update, context(f.captain)), code("INVALID_CAPACITY"));
  const detail = await teamDetail(f.team.teamId, f.captain);
  assert.deepEqual([detail.minTeamSize, detail.maxTeamSize, detail.minCapacity, detail.team.version], [3, 5, 3, 1]);
  await commandTeam(f.team.teamId, "update", { ...update, capacity: 3 }, context(f.captain));
  await pool.query("UPDATE competition SET min_team_size=4 WHERE id=$1", [f.competitionId]);
  await commandTeam(f.team.teamId, "update", { ...update, expectedVersion: 2, capacity: 3, status: "closed" }, context(f.captain));
  assert.equal((await teamDetail(f.team.teamId, f.captain)).team.status, "closed");
});

test("solo registration still needs two recruitment seats and never reaches a database constraint error", async () => {
  const f = await fixture();
  await pool.query("UPDATE competition SET min_team_size=1 WHERE id=$1", [f.competitionId]);
  await assert.rejects(createTeam({ ...f.body, capacity: 1 }, context(await user())), code("INVALID_CAPACITY"));
  const option = (await teamCompetitionOptions()).items.find(item => item.id === f.competitionId);
  assert.deepEqual([option?.minTeamSize, option?.minCapacity], [1, 2]);
  const detail = await teamDetail(f.team.teamId, f.captain);
  assert.deepEqual([detail.minTeamSize, detail.minCapacity], [1, 2]);
});

test("shrinking capacity and final approval cannot leave more active members than available seats", async () => {
  const f = await fixture(3);
  const existing = await apply(f); await leaderApprove(f, existing.application.applicationId!);
  const applicant = await user();
  const application = await commandTeam(f.team.teamId, "join", { expectedVersion: 2, message: "竞争剩余名额" }, context(applicant));
  const outcomes = await Promise.allSettled([
    commandTeam(f.team.teamId, "update", { expectedVersion: 2, name: f.body.name, description: f.body.description, recruitmentText: f.body.recruitmentText, capacity: 2 }, context(f.captain)),
    reviewTeamApplication(application.applicationId!, "leader", { expectedVersion: 1, action: "approve" }, context(f.captain)),
  ]);
  assert.equal(outcomes.filter(outcome => outcome.status === "fulfilled").length, 1);
  const team = (await pool.query("SELECT capacity,version FROM competition_team WHERE id=$1", [f.team.teamId])).rows[0];
  const members = (await pool.query("SELECT count(*)::int n FROM team_membership WHERE team_id=$1 AND status='active'", [f.team.teamId])).rows[0].n;
  const status = (await pool.query("SELECT status FROM team_join_application WHERE id=$1", [application.applicationId])).rows[0].status;
  assert.equal(team.version, 3);
  assert.ok(members <= team.capacity);
  if (status === "approved") {
    assert.equal(members, 3); assert.equal(team.capacity, 3);
    await assert.rejects(commandTeam(f.team.teamId, "update", { expectedVersion: 3, name: f.body.name, description: "", recruitmentText: "", capacity: 2 }, context(f.captain)), code("INVALID_CAPACITY"));
  } else {
    assert.equal(status, "pending_leader_review"); assert.equal(members, 2); assert.equal(team.capacity, 2);
  }
});

test("incomplete profiles cannot create, apply or be confirmed, but rejection still works", async () => {
  const f = await fixture(); const applicant = await user();
  await pool.query('UPDATE "user" SET phone=NULL WHERE id=$1', [applicant.id]);
  await assert.rejects(createTeam(f.body, context(applicant)), code("PROFILE_INCOMPLETE"));
  await assert.rejects(apply(f, applicant), code("PROFILE_INCOMPLETE"));
  await pool.query('UPDATE "user" SET phone=$2 WHERE id=$1', [applicant.id, "13800000001"]);
  const { application } = await apply(f, applicant);
  await pool.query('UPDATE "user" SET student_no=NULL WHERE id=$1', [applicant.id]);
  await assert.rejects(leaderApprove(f, application.applicationId!), code("PROFILE_INCOMPLETE"));
  await reviewTeamApplication(application.applicationId!, "leader", { expectedVersion: 1, action: "reject", reason: "资料不全" }, context(f.captain));
});

test("another student cannot cancel and an administrator cannot impersonate the current captain", async () => {
  const f = await fixture(); const value = await apply(f); const outsider = await user();
  await assert.rejects(reviewTeamApplication(value.application.applicationId!, "cancel", { expectedVersion: 1 }, context(outsider)), code("FORBIDDEN"));
  await assert.rejects(reviewTeamApplication(value.application.applicationId!, "leader", { expectedVersion: 1, action: "approve" }, context(f.admin)), code("FORBIDDEN"));
  assert.deepEqual((await pool.query("SELECT status,version FROM team_join_application WHERE id=$1", [value.application.applicationId])).rows[0], { status: "pending_leader_review", version: 1 });
  assert.equal((await pool.query("SELECT count(*)::int n FROM team_action_log WHERE application_id=$1 AND action IN ('leader_approve','cancel')", [value.application.applicationId])).rows[0].n, 0);
});

test("one applicant racing two teams in the same scope enters exactly one leader review queue", async () => {
  const f = await fixture(); const otherCaptain = await user();
  const otherTeam = await createTeam({ ...f.body, name: "同范围另一队" }, context(otherCaptain));
  const applicant = await user();
  const outcomes = await Promise.allSettled([f.team.teamId, otherTeam.teamId].map(teamId =>
    commandTeam(teamId, "join", { expectedVersion: 1, message: "同范围两队并发申请" }, context(applicant))));
  assert.equal(outcomes.filter(outcome => outcome.status === "fulfilled").length, 1);
  const failed = outcomes.find(outcome => outcome.status === "rejected");
  assert.ok(failed?.status === "rejected" && failed.reason instanceof TeamError && failed.reason.code === "APPLICATION_SCOPE_CONFLICT");
  const pending = (await pool.query("SELECT team_id,status FROM team_join_application WHERE competition_id=$1 AND applicant_user_id=$2", [f.competitionId, applicant.id])).rows;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].status, "pending_leader_review");
  assert.ok([f.team.teamId, otherTeam.teamId].includes(pending[0].team_id));
});

test("recruitment orders recent edits first with a stable team ID tie breaker", async () => {
  const f = await fixture();
  const second = await createTeam(f.body, context(await user()));
  const query = { competitionId: f.competitionId, page: 1 };
  await pool.query("UPDATE competition_team SET updated_at=now() - interval '1 hour' WHERE competition_id=$1", [f.competitionId]);
  const tied = await listTeams(query);
  assert.deepEqual(tied.items.map(team => team.id), [f.team.teamId, second.teamId].sort().reverse());
  await commandTeam(f.team.teamId, "update", {
    expectedVersion: 1, name: "修改后的队名", description: "", recruitmentText: "", capacity: 2,
  }, context(f.captain));
  const result = await listTeams(query);
  assert.deepEqual(result.items.map(team => team.id), [f.team.teamId, second.teamId]);
});

test("registration draft respects advisor limits, stays encrypted and private, and clears on dissolution", async () => {
  const f = await fixture(); const captain = await user();
  await pool.query("UPDATE competition SET advisors_required=true,max_advisors=1 WHERE id=$1", [f.competitionId]);
  const option = (await teamCompetitionOptions()).items.find(item => item.id === f.competitionId)!;
  assert.ok(option.advisorsRequired); assert.equal(option.maxAdvisors, 1);
  const advisor = { name: "合成导师", college: "测试学院", major: "数学", phone: "13800001009", email: "teacher@example.invalid" };
  await assert.rejects(createTeam(f.body, context(captain)), code("INVALID_ADVISORS"));
  await assert.rejects(createTeam({ ...f.body, registrationDraft: { statement: "", advisors: [advisor, advisor] } }, context(captain)), code("INVALID_ADVISORS"));
  const registrationDraft = { statement: "未公开的说明", advisors: [advisor] };
  const team = await createTeam({ ...f.body, registrationDraft }, context(captain));
  const stored = async () => (await pool.query("SELECT registration_draft_ciphertext FROM competition_team WHERE id=$1", [team.teamId])).rows[0].registration_draft_ciphertext;
  assert.ok(await stored());
  assert.doesNotMatch(await stored(), /未公开的说明|合成导师|13800001009|teacher@/);
  const detail = await teamDetail(team.teamId, captain);
  assert.deepEqual(detail.registrationDraft, registrationDraft);
  for (const data of [team, detail.team, await teamDetail(team.teamId, f.admin), await myTeams(captain), await listTeams({competitionId: f.competitionId, page: 1})])
    assert.doesNotMatch(JSON.stringify(data), /registrationDraft|未公开的说明|合成导师|13800001009|teacher@/);
  await commandTeam(team.teamId, "dissolve", { expectedVersion: 1 }, context(captain));
  assert.equal(await stored(), null);
});

test("a lower competition limit applies to the lobby, detail, membership and recruitment changes", async () => {
  const f = await fixture(4);
  const { actor, application } = await apply(f);
  const decision = await leaderApprove(f, application.applicationId!);
  await pool.query("UPDATE competition SET max_team_size=2 WHERE id=$1", [f.competitionId]);
  const list = () => listTeams({ competitionId: f.competitionId, page: 1 });
  assert.equal((await list()).total, 0);
  const detail = await teamDetail(f.team.teamId, f.captain);
  assert.equal(detail.team.capacity, 4);
  assert.equal(detail.team.effectiveCapacity, 2);
  assert.equal((await myTeams(actor)).teams[0].effectiveCapacity, 2);
  await assert.rejects(commandTeam(f.team.teamId, "join", { expectedVersion: decision.teamVersion, message: "" }, context(await user())), code("TEAM_FULL"));
  const { name, description, recruitmentText, capacity } = f.body;
  const update = { name, description, recruitmentText, capacity, expectedVersion: decision.teamVersion, status: "closed" };
  await assert.rejects(commandTeam(f.team.teamId, "update", { ...update, capacity: 3 }, context(f.captain)), code("INVALID_CAPACITY"));
  const closed = await commandTeam(f.team.teamId, "update", update, context(f.captain));
  await commandTeam(f.team.teamId, "update", { ...update, expectedVersion: closed.teamVersion, status: "recruiting" }, context(f.captain));
  await pool.query("UPDATE competition SET max_team_size=3 WHERE id=$1", [f.competitionId]);
  assert.equal((await list()).items[0].effectiveCapacity, 3);
});

test("the personal overview omits application text while the original endpoint keeps its queues", async () => {
  const f = await fixture();
  const { actor } = await apply(f);
  for (const viewer of [actor, f.captain]) {
    const original = await myTeams(viewer);
    assert.match(JSON.stringify(original), /合成申请/);
    const overview = await myTeams(viewer, "overview");
    assert.deepEqual(overview, { teams: original.teams, profileComplete: original.profileComplete, enabled: original.enabled });
  }
});

test("lobby count and pagination include only enabled open teams with a free seat", async () => {
  const f = await fixture();
  const list = () => listTeams({ competitionId: f.competitionId, page: 1 });
  const value = await apply(f);
  assert.equal((await list()).total, 1);
  await leaderApprove(f, value.application.applicationId!);
  assert.equal((await list()).total, 0);
  assert.equal((await myTeams(value.actor)).teams.length, 1);
  await commandTeam(f.team.teamId, "leave", { expectedVersion: 2 }, context(value.actor));
  assert.equal((await list()).total, 1);
  const second = await createTeam(f.body, context(await user()));
  const { name, description, recruitmentText, capacity } = f.body;
  await commandTeam(f.team.teamId, "update", { name, description, recruitmentText, capacity, expectedVersion: 3, status: "closed" }, context(f.captain));
  assert.equal((await list()).total, 1);
  await commandTeam(f.team.teamId, "dissolve", { expectedVersion: 4 }, context(f.captain));
  assert.equal((await list()).total, 1);
  const frozen = await createTeam(f.body, context(await user()));
  await pool.query("UPDATE competition_team SET status='frozen' WHERE id=$1", [frozen.teamId]);
  {
    const page = await list();
    assert.deepEqual(page.items.map(item => item.id), [second.teamId]);
    assert.equal(page.total, 1);
  }
  for (const change of ["registration_start_at=now()+interval '1 hour'", "registration_start_at=null, registration_end_at=now()", "registration_end_at=null, status='finished'"]) {
    await pool.query("UPDATE competition SET " + change + " WHERE id=$1", [f.competitionId]);
    assert.equal((await list()).total, 0);
  }
});
