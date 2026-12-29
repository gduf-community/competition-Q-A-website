import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { SessionUser } from "@/lib/auth/session";
import { resolveCurrentSessionUser } from "@/lib/auth/operator-session";
import * as messaging from "@/server/services/messaging-service";
import { listSiteTeamMembers } from "@/server/repositories/profile-repository";
import { processSecurityRuleBatch } from "@/server/services/security-rule-engine";
import { readProtectedMessage } from "@/lib/security/personal-data";
import * as schema from "@/lib/db/schema";
import { canContactUsers, checkContact, resolveContact, setContactPreference, visibleThreads, type Context, type Source } from "@/server/permissions/messaging-permissions";

const url = new URL(process.env.TEST_DATABASE_URL ?? "about:blank");
if (!["postgres:", "postgresql:"].includes(url.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  || !/^\/[a-z0-9_]+_test$/.test(url.pathname) || url.search) throw Error("Disposable loopback *_test DB required.");
const setup = new Pool({ connectionString: url.toString() });
const name = "contact_" + randomUUID().replaceAll("-", "") + "_test";
url.pathname = "/" + name;
const pool = new Pool({ connectionString: url.toString() });
const db = drizzle(pool, { schema });
const competition = randomUUID(), otherCompetition = randomUUID();
let created = false;
before(async () => {
  await setup.query('CREATE DATABASE "' + name + '"');
  created = true;
  Object.assign(process.env, { DATABASE_URL: url.toString(), APP_DATA_MODE: "database", PG_SSL: "false",
    MESSAGING_ENABLED: "true", MESSAGING_ADMIN_ENABLED: "true", MESSAGING_TEAM_ENABLED: "true",
    MESSAGING_REGISTRATION_ENABLED: "true", MESSAGING_READ_ONLY: "false", MESSAGING_REGISTRATION_COMPETITION_IDS: "",
    PERSONAL_DATA_ENCRYPTION_KEY_ID: "test", PERSONAL_DATA_ENCRYPTION_KEYS: JSON.stringify({ test: "c".repeat(64) }),
    TEAM_ENROLLMENT_ENABLED: "true", TEAM_ENROLLMENT_COMPETITION_IDS: competition });
  const directory = new URL("../../src/lib/db/migrations/", import.meta.url);
  for (const file of (await readdir(directory)).filter(file => file.endsWith(".sql")).sort()) {
    await pool.query(await readFile(new URL(file, directory), "utf8"));
  }
  for (const id of [competition, otherCompetition]) {
    await pool.query(`INSERT INTO competition(id,slug,title,category,summary,department,status,registration_mode,max_team_size)
      VALUES($1::uuid,$1::text,'合成比赛','测试','测试','测试','registration_open','team',2)`, [id]);
  }
});
after(async () => {
  const globals = globalThis as typeof globalThis & { __competitionPool?: Pool; __competitionDb?: unknown };
  await globals.__competitionPool?.end(); delete globals.__competitionPool; delete globals.__competitionDb;
  await pool.end();
  try { if (created) await setup.query('DROP DATABASE "' + name + '"'); } finally { await setup.end(); }
});
async function user() {
  const id = randomUUID();
  await pool.query('INSERT INTO "user" (id,name,email,email_verified) VALUES ($1,$2,$3,now())', [id, "合成用户", id + "@example.invalid"]);
  return { ...(await resolveCurrentSessionUser(id, undefined, db))!, id };
}
function resolve(actor: SessionUser, source: Source) {
  return db.transaction(tx => resolveContact(tx, actor, source, true));
}
function review(actor: SessionUser, context: Context) {
  return db.transaction(tx => checkContact(tx, actor, context, true));
}
async function inbox(actor: SessionUser) {
  const { messageMembers: members, messageThreads: threads } = schema;
  const rows = await db.select({ kind: threads.kind }).from(threads).where(visibleThreads(actor));
  const joined = await db.select({ kind: threads.kind }).from(threads).innerJoin(members, eq(members.threadId, threads.id))
    .where(and(eq(members.userId, actor.id!), visibleThreads(actor)));
  const kinds = rows.map(row => row.kind).sort();
  assert.deepEqual(joined.map(row => row.kind).sort(), kinds);
  return kinds;
}
async function persistThread({ kind, sourceId, ownerId, peerId }: Context) {
  const [{ id }] = await db.insert(schema.messageThreads).values({ kind, sourceId, ownerId, peerId }).returning();
  await db.insert(schema.messageMembers).values([ownerId, peerId].map(userId => ({ threadId: id, userId })));
}

test("site consultations require explicit opt-in, stay private and grant no admin privileges", async () => {
  const member = await user(), student = await user(), stranger = await user();
  const source = { kind: "site", id: member.id } as const;
  process.env.MESSAGING_SITE_ENABLED = "true";
  assert.equal(await resolve(student, source), null);
  await pool.query("INSERT INTO site_team_member(member_key,user_id) VALUES ('example',$1)", [member.id]);
  assert.equal(await resolve(student, source), null);
  await pool.query("UPDATE site_team_member SET accepts_messages=true WHERE user_id=$1", [member.id]);
  assert.deepEqual(await listSiteTeamMembers(), [{ key: "example", userId: member.id, acceptsMessages: true }]);
  await pool.query(`UPDATE "user" SET status='disabled' WHERE id=$1`, [member.id]);
  assert.deepEqual(await listSiteTeamMembers(), []);
  await assert.rejects(messaging.send(student, { source }, "停用账号", randomUUID()), { status: 403 });
  await pool.query(`UPDATE "user" SET status='active' WHERE id=$1`, [member.id]);
  await assert.rejects(pool.query("INSERT INTO site_team_member(member_key,user_id) VALUES ('duplicate',$1)", [member.id]), { code: "23505" });
  await assert.rejects(pool.query("INSERT INTO messaging_thread(kind,source_id,owner_id,peer_id) VALUES ('site',$1,$2,$3)",
    [stranger.id, member.id, student.id]), { code: "23514" });
  assert.equal(await resolve(member, source), null);
  assert.equal(canContactUsers(member), false);
  assert.equal(await resolve(member, { kind: "admin", id: student.id }), null);
  process.env.MESSAGING_SITE_ENABLED = "false";
  await assert.rejects(messaging.preview(student, source), { status: 409 });
  process.env.MESSAGING_SITE_ENABLED = "true";
  assert.equal((await messaging.preview(student, source)).thread.peer.role, "staff");
  await pool.query(`UPDATE "user" SET email_verified=NULL WHERE id=$1`, [student.id]);
  await assert.rejects(messaging.send(student, { source }, "未验证账号", randomUUID()), { status: 409 });
  await pool.query(`UPDATE "user" SET email_verified=now() WHERE id=$1`, [student.id]);
  const { threadId } = await messaging.send(student, { source }, "咨询", randomUUID());
  assert.deepEqual(await inbox(member), ["site"]);
  assert.deepEqual(await inbox(stranger), []);
  await assert.rejects(messaging.history(stranger, threadId, {}), { status: 403 });
  await assert.rejects(messaging.send(stranger, { threadId }, "第三方", randomUUID()), { status: 403 });
  for (let i = 0; i < 2; i++) await messaging.send(student, { threadId }, "补充", randomUUID());
  await assert.rejects(messaging.send(student, { source }, "超额", randomUUID()), { status: 409 });
  await messaging.send(member, { threadId }, "回复", randomUUID());
  await messaging.send(student, { threadId }, "谢谢", randomUUID());
  await messaging.updateMember(member, threadId, { blocked: true });
  await assert.rejects(messaging.send(student, { threadId }, "拉黑后", randomUUID()), { status: 409 });
  await messaging.updateMember(member, threadId, { blocked: false });
  await pool.query("DELETE FROM site_team_member WHERE user_id=$1", [member.id]);
  assert.deepEqual(await inbox(member), []);
  await assert.rejects(messaging.history(member, threadId, {}), { status: 403 });
  assert.equal((await messaging.history(student, threadId, {})).thread.canSend, false);
  await assert.rejects(messaging.send(student, { threadId }, "解绑后", randomUUID()), { status: 409 });
  process.env.MESSAGING_SITE_ENABLED = "false";
});

test("team contact follows the real applicant and active membership through rejection, reapplication, freeze and departure", async () => {
  const captain = await user(), applicant = await user(), other = await user();
  const team = randomUUID(), scope = competition + ":";
  await db.transaction(async tx => {
    await tx.insert(schema.competitionTeams).values({ id: team, competitionId: competition, captainUserId: captain.id!,
      name: "合成队", description: "", recruitmentText: "", capacity: 2, scopeKey: scope });
    await tx.insert(schema.teamMemberships).values({ teamId: team, competitionId: competition, scopeKey: scope,
      userId: captain.id!, role: "captain", origin: "create" });
  });
  const source = { kind: "team", id: team } as const;
  const context = await resolve(applicant, source);
  assert.ok(context?.canSend && context.acceptsMessages && !context.activeMember && !context.hasApplication);
  assert.equal(context.ownerId, captain.id);
  assert.equal(context.peerId, applicant.id);
  assert.equal(await resolve(captain, source), null);
  assert.equal(await review(other, context), null);
  await persistThread(context);
  assert.deepEqual(await inbox(other), []);
  assert.deepEqual(await inbox(captain), ["team"]);
  assert.equal(await db.transaction(tx => setContactPreference(tx, other, team, false)), false);
  assert.equal(await db.transaction(tx => setContactPreference(tx, captain, team, false)), true);
  assert.equal((await review(applicant, context))?.acceptsMessages, false);
  const apply = async (attemptNo: number) => {
    const id = randomUUID();
    await db.insert(schema.teamJoinApplications).values({ id, teamId: team, competitionId: competition, scopeKey: scope,
      applicantUserId: applicant.id!, attemptNo, message: "" });
    return { kind: "application", id } as const;
  };
  const first = await apply(1);
  assert.equal(await resolve(other, first), null);
  assert.ok((await resolve(captain, first))?.hasApplication);
  await pool.query("UPDATE team_join_application SET status='rejected_by_leader' WHERE id=$1", [first.id]);
  assert.equal((await review(applicant, context))?.canSend, false);
  const second = await apply(2);
  assert.equal(await resolve(captain, first), null);
  assert.equal((await resolve(captain, second))?.canSend, true);
  const member = { kind: "membership", id: randomUUID() } as const;
  await pool.query(`WITH approval AS (UPDATE team_join_application SET status='approved' WHERE id=$1 RETURNING *)
    INSERT INTO team_membership(id,team_id,competition_id,scope_key,user_id,role,origin,origin_application_id)
    SELECT $2,team_id,competition_id,scope_key,applicant_user_id,'member','review',id FROM approval`, [second.id, member.id]);
  assert.equal((await resolve(other, source))?.canSend, false);
  assert.equal(await resolve(other, member), null);
  assert.equal((await resolve(captain, member))?.activeMember, true);
  await pool.query("UPDATE competition_team SET status='frozen' WHERE id=$1", [team]);
  assert.ok((await review(applicant, context))?.canSend);
  await pool.query("UPDATE competition_team SET status='recruiting' WHERE id=$1", [team]);
  await pool.query("UPDATE team_membership SET status='left',left_at=now() WHERE id=$1", [member.id]);
  assert.equal((await review(captain, context))?.canSend, false);
  assert.equal(await resolve(captain, member), null);
});

test("registration and direct admin contacts have separate authority even with the same two participants", async () => {
  const student = await user(), admin = await user(), outsider = await user();
  const registration = randomUUID(), regSource = { kind: "registration", id: "MSG-0123" } as const;
  const direct = { kind: "admin", id: student.id! } as const;
  await pool.query(`WITH f AS (INSERT INTO registration_form(competition_id) VALUES($1) RETURNING id),
      v AS (INSERT INTO registration_form_version(form_id,version_no) SELECT id,1 FROM f RETURNING id)
    INSERT INTO registration(id,registration_no,competition_id,applicant_user_id,form_version_id,apply_mode,status)
      SELECT $2,$3,$1,$4,id,'team','submitted' FROM v`, [competition, registration, regSource.id, student.id]);
  await db.insert(schema.roleAssignments).values([
    { userId: admin.id!, role: "temporary_admin", scopeType: "global" },
    { userId: admin.id!, role: "competition_admin", scopeType: "competition", competitionId: otherCompetition },
    { userId: admin.id!, role: "content_editor", scopeType: "global" },
  ]);
  const fresh = async () => (await resolveCurrentSessionUser(admin.id!, undefined, db))!;
  assert.equal(canContactUsers(await fresh()), false);
  assert.equal(await resolve(await fresh(), direct), null);
  assert.equal(await resolve(await fresh(), regSource), null);
  const grantId = randomUUID();
  await db.insert(schema.roleAssignments).values({ userId: admin.id!, role: "competition_admin", scopeType: "competition", competitionId: competition, id: grantId });
  const scoped = await fresh();
  const context = await resolve(scoped, regSource);
  assert.ok(context?.canSend);
  assert.equal(context.sourceId, registration);
  assert.equal(context.registrationNo, regSource.id);
  assert.equal(context.grantId, grantId);
  assert.equal(await resolve(scoped, direct), null);
  await persistThread(context);
  process.env.MESSAGING_REGISTRATION_COMPETITION_IDS = otherCompetition;
  try {
    assert.equal(await resolve(scoped, regSource), null);
    assert.equal((await review(student, context))?.canSend, false);
  } finally { process.env.MESSAGING_REGISTRATION_COMPETITION_IDS = ""; }
  await db.insert(schema.roleAssignments).values({ userId: admin.id!, role: "super_admin", scopeType: "global" });
  const privileged = await fresh();
  assert.ok(canContactUsers(privileged));
  assert.equal(await resolve(privileged, { kind: "admin", id: admin.id! }), null);
  const individual = await resolve(privileged, direct);
  assert.ok(individual?.canSend);
  await persistThread(individual);
  assert.deepEqual(await inbox(outsider), []);
  assert.deepEqual(await inbox(privileged), ["admin", "registration"]);
  await pool.query("UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1 AND role='super_admin'", [admin.id]);
  assert.equal(await review(privileged, individual), null);
  assert.equal((await review(student, individual))?.canSend, false);
  assert.deepEqual(await inbox(privileged), ["registration"]);
  await pool.query("UPDATE registration SET status='withdrawn' WHERE id=$1", [registration]);
  assert.equal((await review(scoped, context))?.canSend, false);
  await pool.query("UPDATE role_assignment SET expires_at=now()-interval '1 second' WHERE id=$1", [grantId]);
  assert.equal(await review(scoped, context), null);
  assert.equal((await review(student, context))?.canSend, false);
  assert.deepEqual(await inbox(privileged), []);
  assert.deepEqual(await inbox(student), ["admin", "registration"]);
});

test("inbox pagination keeps its microsecond boundary when the last thread receives a reply", async () => {
  const peer = await user();
  const target = { source: { kind: "admin", id: peer.id } } as const;
  const ids: string[] = [];
  for (let n = 0; n < 21; n++) {
    const operator = await user();
    await db.insert(schema.roleAssignments).values({ userId: operator.id, role: "super_admin", scopeType: "global" });
    const { threadId } = await messaging.send(operator, target, "合成消息", randomUUID());
    ids.push(threadId);
    await pool.query("UPDATE messaging_thread SET updated_at='2026-12-01 00:00:00.123999+00'::timestamptz - $2::int * interval '1 microsecond' WHERE id=$1", [threadId, n]);
  }
  const page = await messaging.inbox(peer, { kind: "admin" });
  assert.deepEqual(page.items.map(item => item.id), ids.slice(0, 20));
  const next = async () => (await messaging.inbox(peer, { kind: "admin", before: page.nextCursor ?? ids[19] })).items.map(item => item.id);
  assert.deepEqual(await next(), [ids[20]]);
  await messaging.send(peer, { threadId: ids[19] }, "合成回复", randomUUID());
  assert.deepEqual(await next(), [ids[20]]);
  assert.equal((await messaging.inbox(peer, {})).items[0].id, ids[19]);
});

test("read-only mode preserves the captain preference and disables its control", async () => {
  const captain = await user();
  const teamId = randomUUID();
  await db.transaction(async tx => {
    await tx.insert(schema.competitionTeams).values({ id: teamId, competitionId: competition, captainUserId: captain.id,
      name: "合成只读队", description: "", recruitmentText: "", capacity: 2, scopeKey: competition + ":" });
    await tx.insert(schema.teamMemberships).values({ teamId, competitionId: competition, scopeKey: competition + ":",
      userId: captain.id, role: "captain", origin: "create" });
  });
  process.env.MESSAGING_READ_ONLY = "true";
  try {
    await assert.rejects(messaging.preferences(captain, teamId, false), { code: "READ_ONLY" });
    assert.equal((await messaging.unread(captain)).readOnly, true);
    assert.equal((await pool.query("SELECT accepts_messages FROM competition_team WHERE id=$1", [teamId])).rows[0].accepts_messages, true);
  } finally { process.env.MESSAGING_READ_ONLY = "false"; }
});

test("messaging rejects invalid session deadlines even when account data is current", async () => {
  const operator = await user(), peer = await user();
  await db.insert(schema.roleAssignments).values({ userId: operator.id, role: "super_admin", scopeType: "global" });
  const target = { source: { kind: "admin", id: peer.id } } as const;
  for (const sessionExpiresAt of [0, Date.now() - 1, NaN]) {
    await assert.rejects(messaging.send({ ...operator, sessionExpiresAt }, target, "合成消息", randomUUID()), { status: 403 });
  }
  assert.equal((await pool.query("SELECT 1 FROM messaging_thread WHERE owner_id=$1", [operator.id])).rowCount, 0);
});

test("messaging locks concurrent first sends and rolls back if the administrator audit fails", async () => {
  const operator = await user(), peer = await user();
  await db.insert(schema.roleAssignments).values({ userId: operator.id, role: "super_admin", scopeType: "global" });
  const actor = { ...(await resolveCurrentSessionUser(operator.id, undefined, db))!, id: operator.id };
  const target = { source: { kind: "admin", id: peer.id } } as const;
  const key = randomUUID(), text = "加密合成私信";
  const write = () => messaging.send(actor, target, text, key);
  await pool.query("ALTER TABLE messaging_audit ADD CONSTRAINT reject_test_sends CHECK (action <> 'send') NOT VALID");
  try {
    await assert.rejects(write());
    assert.equal((await pool.query("SELECT 1 FROM messaging_thread WHERE owner_id=$1", [actor.id])).rowCount, 0);
  } finally { await pool.query("ALTER TABLE messaging_audit DROP CONSTRAINT reject_test_sends"); }
  const receipts = await Promise.all(Array.from({ length: 20 }, write));
  assert.equal(new Set(receipts.map(row => row.message.id)).size, 1);
  const { threadId, message } = receipts[0];
  assert.equal((await pool.query("SELECT 1 FROM messaging_audit WHERE subject_id=$1", [message.id])).rowCount, 1);
  const stored = (await pool.query("SELECT * FROM messaging_message WHERE thread_id=$1", [threadId])).rows;
  assert.equal(stored.length, 1);
  assert.match(stored[0].ciphertext, /^v1\.test\./);
  assert.ok(!JSON.stringify(stored).includes(text));
  assert.throws(() => readProtectedMessage(stored[0].ciphertext, "messageReport"));
  assert.equal((await messaging.unread(peer)).unread, 1);
  await messaging.updateMember(peer, threadId, { muted: true });
  assert.equal((await messaging.unread(peer)).unread, 0);
  const page = await messaging.inbox(peer, { kind: "admin" });
  assert.equal(page.items[0].unread, 1);
  assert.equal(page.items[0].lastText, text);
  assert.equal((await messaging.inbox(peer, { kind: "team" })).items.length, 0);
  await messaging.updateMember(peer, threadId, { muted: false });
  assert.equal((await messaging.unread(peer)).unread, 1);
  await messaging.reportMessage(peer, message.id, "举报原因");
  const report = (await pool.query("SELECT reason_ciphertext FROM messaging_report WHERE message_id=$1", [message.id])).rows[0];
  assert.equal(readProtectedMessage(report.reason_ciphertext, "messageReport"), "举报原因");
  assert.ok(!report.reason_ciphertext.includes("举报原因"));
  process.env.MESSAGING_ADMIN_ENABLED = "false";
  try {
    await assert.rejects(messaging.preview(actor, target.source), { status: 409 });
    assert.equal((await messaging.history(peer, threadId, {})).thread.canSend, false);
    await assert.rejects(messaging.send(peer, { threadId }, "只读", randomUUID()), { status: 409 });
  } finally { process.env.MESSAGING_ADMIN_ENABLED = "true"; }
  await pool.query(`INSERT INTO messaging_message(thread_id,seq,sender_id,client_id,request_ref,ciphertext)
    SELECT $1,n,$2,gen_random_uuid(),'fixture',$3 FROM generate_series(2,500) n`, [threadId, actor.id, stored[0].ciphertext]);
  await pool.query("UPDATE messaging_thread SET last_seq=500 WHERE id=$1", [threadId]);
  await assert.rejects(messaging.send(actor, { threadId }, "超额", randomUUID()), { status: 429 });
  assert.equal((await write()).message.id, message.id);
  const history = await messaging.history(peer, threadId, { before: 101 });
  assert.deepEqual([history.items[0].seq, history.items.at(-1)?.seq, history.hasMore], [51, 100, true]);
  assert.deepEqual((await messaging.history(peer, threadId, { after: 498 })).items.map(m => m.seq), [499, 500]);
});

test("security center alerts on repeated server-side private message limits without including message content", async () => {
  const actor = await user();
  await pool.query(`INSERT INTO security_events(source,event_type,user_id,path,status)
    SELECT CASE WHEN n=10 THEN 'client' ELSE 'app' END,'messaging.rate_limited',$1,'/api/me/messages',429
    FROM generate_series(1,10) n`, [actor.id]);
  const processBatch = () => processSecurityRuleBatch(new Date(Date.now() + 1000));
  assert.equal((await processBatch()).alerts, 0);
  await pool.query("INSERT INTO security_events(source,event_type,user_id,path,status) VALUES ('app','messaging.rate_limited',$1,'/api/me/messages',429)", [actor.id]);
  assert.equal((await processBatch()).alerts, 1);
  const [alert] = (await pool.query("SELECT * FROM security_alerts WHERE rule_id='MESSAGING_LIMIT_BURST'")).rows;
  assert.equal(alert.event_count, 10);
  assert.equal(alert.target_value, actor.id);
  assert.equal((await pool.query("SELECT 1 FROM messaging_audit WHERE target_id=$1", [actor.id])).rowCount, 0);
});
