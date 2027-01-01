import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Pool } from "pg";

import {
  createHallOfFameEntry,
  deleteHallOfFameEntry,
  getForUser,
  getOneAdmin,
  listActive,
  listAllAdmin,
  updateHallOfFameEntry,
  withdrawHallOfFameApplication,
} from "@/server/repositories/hall-of-fame-repository";
import { getHallOfFameEntries } from "@/server/repositories/profile-repository";
import { getMyHallOfFame, HallEnrollmentError } from "@/server/services/hall-of-fame-enrollment-service";
import { addHallOfFameMilestone, changeHallInvitation, editHallOfFameAdmin, getHallOfFameAdmin, listHallOfFameAdmin, withdrawUnpublishedHallEntry } from "@/server/services/hall-of-fame-management-service";

// 与既有 DB harness 一样，只接受 loopback 的可丢弃 *_test 库。
const rawUrl = process.env.TEST_DATABASE_URL;
if (!rawUrl) throw new Error("TEST_DATABASE_URL is required; use a disposable local PostgreSQL *_test database.");
const url = new URL(rawUrl);
if (!["postgres:", "postgresql:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !/^\/[a-z0-9_]+_test$/.test(url.pathname) || url.search) {
  throw new Error("Database tests require a loopback PostgreSQL *_test database without URL options.");
}

const databaseName = `regression_${randomUUID().replaceAll("-", "")}_test`;
const setupPool = new Pool({ connectionString: rawUrl, connectionTimeoutMillis: 5000 });
url.pathname = `/${databaseName}`;
const testPool = new Pool({ connectionString: url.toString(), connectionTimeoutMillis: 5000 });
let databaseCreated = false;
let restrictViolationCode = "23503";

before(async () => {
  await setupPool.query(`CREATE DATABASE "${databaseName}"`);
  databaseCreated = true;
  // PG18 distinguishes RESTRICT from NO ACTION with restrict_violation.
  const version = Number((await testPool.query("SHOW server_version_num")).rows[0].server_version_num);
  restrictViolationCode = version >= 180000 ? "23001" : "23503";
  process.env.DATABASE_URL = url.toString();
  process.env.PG_SSL = "false";
  const client = await testPool.connect();
  try {
    const directory = new URL("../../src/lib/db/migrations/", import.meta.url);
    const files = (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort();
    // 生产 runner 会按文件名重放；空库和重复执行都必须成功。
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

function pgError(error: unknown) {
  let current = error as { code?: unknown; constraint?: unknown; cause?: unknown } | null | undefined;
  while (current) {
    if (typeof current.code === "string") return current;
    current = current.cause as typeof current;
  }
  return undefined;
}

async function rejectsWithCode(run: () => Promise<unknown>, code: string, constraint?: string) {
  await assert.rejects(run, (error: unknown) => {
    const actual = pgError(error);
    assert.equal(actual?.code, code);
    if (constraint) assert.equal(actual?.constraint, constraint);
    return true;
  });
}

async function createUser(name: string, status = "active") {
  const id = randomUUID();
  await query(
    'INSERT INTO "user" (id, name, email, college, status) VALUES ($1,$2,$3,$4,$5)',
    [id, name, `${id}@example.invalid`, "合成学院", status],
  );
  return id;
}

async function insertLegacyEntry(
  userId: string,
  options: { status?: string; displayOrder?: number; tag?: string } = {},
) {
  const { rows } = await query(
    `INSERT INTO hall_of_fame_entry (user_id, tag, bio, status, display_order)
     VALUES ($1, $2, '', $3, $4) RETURNING id`,
    [userId, options.tag ?? `合成标签-${randomUUID().slice(0, 8)}`, options.status ?? "active", options.displayOrder ?? 0],
  );
  return rows[0].id as string;
}

async function insertExtendedEntry(userId: string) {
  const { rows } = await query(
    `INSERT INTO hall_of_fame_entry (
       user_id, tag, bio, status, display_order, level, member_status,
       display_name, display_grade, display_college, display_major,
       portrait_key, portrait_thumb_key, pending_portrait_key, pending_portrait_thumb_key,
       public_consent_at, revision
     ) VALUES ($1, '合成标签', '', 'active', 0, 1, 'serving',
       '合成展示名', '2023级', '合成学院', '合成专业',
       'uploads/private/hall/portrait.jpg', 'uploads/private/hall/portrait-thumb.jpg',
       NULL, NULL, now(), 0)
     RETURNING id`,
    [userId],
  );
  return rows[0].id as string;
}

async function entryRow(id: string) {
  const { rows } = await query(
    `SELECT id, user_id, tag, bio, admin_bio, status, display_order,
            level, member_status, display_name, display_grade, display_college, display_major,
            portrait_key, portrait_thumb_key, pending_portrait_key, pending_portrait_thumb_key,
            public_consent_at, revision, created_at, updated_at
     FROM hall_of_fame_entry WHERE id = $1`,
    [id],
  );
  return rows[0] as Record<string, unknown>;
}

test("legacy active rows still render through the old repository and keep new columns nullable", async () => {
  const second = await createUser("旧成员二");
  const first = await createUser("旧成员一");
  const candidate = await createUser("旧候选人");
  const firstEntry = await insertLegacyEntry(first, { displayOrder: 1, tag: "旧标签一" });
  const secondEntry = await insertLegacyEntry(second, { displayOrder: 2, tag: "旧标签二" });
  await insertLegacyEntry(candidate, { displayOrder: 0, status: "candidate", tag: "旧候选人标签" });

  const active = await listActive();
  assert.deepEqual(active.map((row) => row.id), [firstEntry, secondEntry]);
  assert.equal(active[0].userName, "旧成员一");
  assert.equal(active[0].tag, "旧标签一");
  assert.equal(active[0].status, "active");
  assert.equal("level" in active[0], false);
  assert.equal("portraitKey" in active[0], false);

  const publicRows = await getHallOfFameEntries();
  assert.deepEqual(publicRows.map((row) => row.id), [firstEntry, secondEntry]);
  assert.deepEqual(Object.keys(publicRows[0]).sort(), [
    "bio", "college", "displayGrade", "displayMajor", "displayOrder", "id", "inductionYear",
    "level", "memberStatus", "portraitThumbUrl", "portraitUrl", "tag", "userId", "userImage",
    "userName",
  ]);
  // Legacy rows keep every new public field empty; only consented, published photos expose keys.
  assert.equal(publicRows[0].level, null);
  assert.equal(publicRows[0].memberStatus, null);
  assert.equal(publicRows[0].displayGrade, null);
  assert.equal(publicRows[0].displayMajor, null);
  assert.equal(publicRows[0].inductionYear, null);
  assert.equal(publicRows[0].portraitUrl, null);
  assert.equal(publicRows[0].portraitThumbUrl, null);

  const adminRows = await listAllAdmin();
  assert.deepEqual(adminRows.map((row) => row.id), [
    await entryIdForUser(candidate), firstEntry, secondEntry,
  ]);
  assert.equal(adminRows[1].tag, "旧标签一");
  const firstAdmin = adminRows.find((row) => row.id === firstEntry)!;
  assert.equal(firstAdmin.level, null);
  assert.equal(firstAdmin.memberStatus, null);
  assert.equal(firstAdmin.displayName, null);
  assert.equal(firstAdmin.publicConsentAt, null);
  assert.equal(firstAdmin.revision, 0);
  assert.equal(firstAdmin.photoStatus, "unsubmitted");

  const raw = await entryRow(firstEntry);
  assert.equal(raw.level, null);
  assert.equal(raw.member_status, null);
  assert.equal(raw.display_name, null);
  assert.equal(raw.portrait_key, null);
  assert.equal(raw.pending_portrait_key, null);
  assert.equal(raw.public_consent_at, null);
  assert.equal(raw.revision, 0);

  await updateHallOfFameEntry(firstEntry, { tag: "更新后的旧标签" });
  assert.equal((await entryRow(firstEntry)).tag, "更新后的旧标签");
  assert.equal((await entryRow(firstEntry)).revision, 0);

  const invitedUser = await createUser("新建成员");
  const created = await createHallOfFameEntry({ email: `${invitedUser}@example.invalid`, tag: "新建标签" }, first);
  assert.equal((await entryRow(created.id)).revision, 0);
  assert.equal((await entryRow(created.id)).level, null);
  assert.equal((await entryRow(created.id)).member_status, null);

  const forUser = await getForUser(first);
  assert.equal(forUser?.id, firstEntry);
  assert.equal(forUser?.tag, "更新后的旧标签");
});

test("admin invitation persists member number, supports revision-checked edits and clearing", async () => {
  const actorId = await createUser("编号管理员");
  const userId = await createUser("编号成员");
  const created = await createHallOfFameEntry({
    userId, level: 1, memberStatus: "serving", achievementYear: 2025,
    eventYear: 2026, inductionReason: "合成竞赛获奖", memberNumber: "25-01-001",
  }, actorId);
  assert.equal(created.memberNumber, "25-01-001");
  assert.equal((await getOneAdmin(created.id))?.memberNumber, "25-01-001");
  const edited = await editHallOfFameAdmin(created.id, actorId, { memberNumber: "26-01-002" }, created.revision);
  assert.equal(edited.memberNumber, "26-01-002");
  await assert.rejects(() => editHallOfFameAdmin(created.id, actorId, { memberNumber: null }, created.revision));
  const cleared = await editHallOfFameAdmin(created.id, actorId, { memberNumber: null }, edited.revision);
  assert.equal(cleared.memberNumber, null);
  assert.equal((await getOneAdmin(created.id))?.memberNumber, null);
});

test("invitation correction, withdrawal and reissue are scoped, atomic and versioned", async () => {
  const admin = await createUser("邀请管理员");
  const userId = await createUser("纠错成员");
  const invitation = { userId, level: 3 as const, memberStatus: "serving" as const,
    achievementYear: 2024, eventYear: 2025, inductionReason: "原入选理由" };
  const { id } = await createHallOfFameEntry(invitation, admin);
  const correct = { action: "correctLevel" as const, expectedRevision: 0, toLevel: 1 as const };
  const reissue = { action: "reinvite" as const, expectedRevision: 2,
    invitation: { ...invitation, level: 2 as const, memberStatus: "honorary" as const, inductionReason: "重新入选" } };
  const read = () => getHallOfFameAdmin(id, true);
  assert.equal((await read())?.canCorrectLevel, true);
  await assert.rejects(changeHallInvitation(id, admin, { ...correct, toLevel: 3 }), /不同/);
  await changeHallInvitation(id, admin, correct);
  await assert.rejects(changeHallInvitation(id, admin, correct), /记录已变化/);
  const fixed = await read();
  assert.equal(fixed?.level, 1);
  assert.equal(fixed?.status, "invited");
  assert.deepEqual(fixed?.milestones?.map(m => [m.toLevel, m.reason, m.eventYear]), [[1, "原入选理由", 2025]]);
  await query("UPDATE hall_of_fame_entry SET status = 'candidate', public_consent_at = now() WHERE id = $1", [id]);
  await query(`INSERT INTO hall_of_fame_photo_request (entry_id,applicant_id,photo_key,status,expected_revision)
    VALUES ($1,$2,'old.jpg','approved',1), ($1,$2,'pending.jpg','pending',1)`, [id, userId]);
  await withdrawUnpublishedHallEntry({ id, expectedRevision: 1 }, admin);
  assert.equal((await read())?.canReinvite, true);
  assert.equal((await query("SELECT id FROM hall_of_fame_photo_request WHERE entry_id=$1 AND status IN ('pending', 'approved')", [id])).rowCount, 0);
  assert.equal((await listHallOfFameAdmin({ status: "hidden" })).find(e => e.id === id)?.canReinvite, true);
  await assert.rejects(changeHallInvitation(id, admin, { ...correct, expectedRevision: 2 }), /仅可纠正/);
  await assert.rejects(changeHallInvitation(id, admin, { ...reissue, invitation: { ...invitation, userId: admin } }), /原有效账号/);
  await query("INSERT INTO hall_of_fame_photo_request (entry_id,applicant_id,photo_key,status,expected_revision,review_comment,reviewed_at) VALUES ($1,$2,'rejected.jpg','rejected',1,'previous round',now())", [id, userId]);
  const results = await Promise.allSettled([changeHallInvitation(id, admin, reissue), changeHallInvitation(id, admin, reissue)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  const sent = await read();
  assert.equal(sent?.status, "invited");
  assert.equal(sent?.level, 2);
  assert.equal(sent?.memberStatus, "honorary");
  assert.equal(sent?.publicConsentAt, null);
  assert.equal(sent?.photoReviewStatus, "unsubmitted");
  assert.equal((await listHallOfFameAdmin({ status: "invited" })).find(e => e.id === id)?.photoReviewStatus, "unsubmitted");
  const mine = await getMyHallOfFame(userId);
  assert.equal(mine?.photoReviewStatus, "unsubmitted");
  assert.equal(mine?.photoReviewComment, null);
  assert.equal(mine?.photoReviewedAt, null);
  assert.equal((await query("SELECT id FROM hall_of_fame_photo_request WHERE entry_id=$1 AND status='rejected' AND review_comment='previous round' AND reviewed_at IS NOT NULL", [id])).rowCount, 1);
  assert.equal(sent?.revision, 3);
  assert.deepEqual(sent?.milestones?.map(m => m.reason), ["重新入选"]);
  assert.equal((await query("SELECT id FROM hall_of_fame_photo_request WHERE entry_id=$1 AND status IN ('pending', 'approved')", [id])).rowCount, 0);
  assert.equal((await query("SELECT id FROM hall_of_fame_audit_log WHERE entry_id=$1 AND action IN ('correct_level','reinvite')", [id])).rowCount, 2);
  const readWithdrawalEvidence = async () => ({
    photos: (await query("SELECT * FROM hall_of_fame_photo_request WHERE entry_id=$1 ORDER BY id", [id])).rows,
    audit: (await query("SELECT * FROM hall_of_fame_audit_log WHERE entry_id=$1 ORDER BY id", [id])).rows,
  });
  const beforeStaleWithdrawal = await readWithdrawalEvidence();
  await assert.rejects(withdrawUnpublishedHallEntry({ userId, expectedRevision: 0 }, userId), { code: "VERSION_CONFLICT" });
  assert.deepEqual(await readWithdrawalEvidence(), beforeStaleWithdrawal);
  assert.deepEqual(await read(), sent);
  await withdrawUnpublishedHallEntry({ userId, expectedRevision: 3 }, userId);
  assert.equal((await read())?.canReinvite, false);
  await assert.rejects(changeHallInvitation(id, admin, { ...reissue, expectedRevision: 4 }), /原有效账号/);
});

test("stale promotion and correction preserve both year pairs and do not duplicate history", async () => {
  const admin = await createUser("调级管理员");
  const userId = await createUser("履历核对成员");
  const { id } = await createHallOfFameEntry({
    userId, level: 2, memberStatus: "serving", achievementYear: 2023, eventYear: 2024, inductionReason: "省赛一等奖",
  }, admin);
  const read = () => getHallOfFameAdmin(id, true);
  const original = await read();
  const correction = { action: "correctLevel", toLevel: 3, expectedRevision: 0 } as const;
  const promotion = {
    eventType: "promoted", fromLevel: 2, toLevel: 1, expectedRevision: 0,
    achievementYear: 2025, eventYear: 2026, reason: "全国竞赛一等奖",
  } as const;

  await changeHallInvitation(id, admin, correction);
  await assert.rejects(addHallOfFameMilestone(id, admin, promotion), { code: "VERSION_CONFLICT" });
  const corrected = await read();
  assert.equal(corrected?.revision, 1);
  assert.equal(corrected?.level, 3);
  assert.deepEqual(corrected?.milestones, [{ ...original?.milestones?.[0], toLevel: 3 }]);

  await addHallOfFameMilestone(id, admin, { ...promotion, fromLevel: 3, expectedRevision: 1 });
  await assert.rejects(changeHallInvitation(id, admin, { ...correction, toLevel: 2, expectedRevision: 1 }), { code: "VERSION_CONFLICT" });
  await assert.rejects(changeHallInvitation(id, admin, { ...correction, toLevel: 2, expectedRevision: 2 }), { code: "INVALID_STATE" });
  const saved = await read();
  assert.equal(saved?.revision, 2);
  assert.equal(saved?.level, 1);
  assert.equal(saved?.canCorrectLevel, false);
  assert.equal(saved?.status, "invited");
  assert.equal(saved?.memberStatus, "serving");
  assert.deepEqual(saved?.milestones?.map(m => [
    m.eventType, m.fromLevel, m.toLevel, m.achievementYear, m.eventYear, m.reason,
  ]), [
    ["inducted", null, 3, 2023, 2024, "省赛一等奖"],
    ["promoted", 3, 1, 2025, 2026, "全国竞赛一等奖"],
  ]);
});

test("reinvitation after promotion keeps the first public year and the current invitation separate", async () => {
  const admin = await createUser("履历管理员");
  const userId = await createUser("跨年重邀成员");
  const invitation = { userId, level: 3, memberStatus: "serving", achievementYear: 2023, eventYear: 2024,
    inductionReason: "第一次入选" } as const;
  const { id } = await createHallOfFameEntry(invitation, admin);
  await addHallOfFameMilestone(id, admin, {
    eventType: "promoted", fromLevel: 3, toLevel: 2, achievementYear: 2024, eventYear: 2025,
    reason: "第二次获奖", expectedRevision: 0,
  });
  await withdrawUnpublishedHallEntry({ id, expectedRevision: 1 }, admin);
  await changeHallInvitation(id, admin, { action: "reinvite", expectedRevision: 2, invitation: {
    ...invitation, level: 1, achievementYear: 2025, eventYear: 2026, inductionReason: "本轮入选",
  } });
  const mine = await getMyHallOfFame(userId);
  assert.deepEqual([mine?.eventYear, mine?.achievementYear, mine?.inductionReason], [2026, 2025, "本轮入选"]);
  const detail = await getHallOfFameAdmin(id, true);
  assert.deepEqual(detail?.milestones?.map(m => [m.eventType, m.eventYear, m.reason]), [
    ["inducted", 2024, "第一次入选"], ["promoted", 2025, "第二次获奖"], ["inducted", 2026, "本轮入选"],
  ]);
  await query("UPDATE hall_of_fame_entry SET status='active', public_consent_at=now() WHERE id=$1", [id]);
  assert.equal((await getHallOfFameEntries()).find(row => row.id === id)?.inductionYear, 2024);
});

async function entryIdForUser(userId: string) {
  const { rows } = await query("SELECT id FROM hall_of_fame_entry WHERE user_id = $1", [userId]);
  return rows[0].id as string;
}

test("admin hall mapping exposes display snapshots and photo status without private keys", async () => {
  const publishedUser = await createUser("正式照片成员");
  const publishedEntryId = await insertExtendedEntry(publishedUser);

  const pendingUser = await createUser("待审照片成员");
  const { rows: pendingRows } = await query(
    `INSERT INTO hall_of_fame_entry (
       user_id, tag, status, level, member_status, display_name,
       portrait_key, pending_portrait_key, pending_portrait_thumb_key, revision
     ) VALUES ($1, '待审标签', 'candidate', 2, 'honorary', '待审展示名',
       'uploads/private/hall/published.jpg', 'uploads/private/hall/pending.jpg',
       'uploads/private/hall/pending-thumb.jpg', 3)
     RETURNING id`,
    [pendingUser],
  );
  const pendingEntryId = pendingRows[0].id as string;

  const legacyUser = await createUser("无照片成员");
  const legacyEntryId = await insertLegacyEntry(legacyUser);

  const rows = await listAllAdmin();
  const published = rows.find((row) => row.id === publishedEntryId)!;
  assert.equal(published.level, 1);
  assert.equal(published.memberStatus, "serving");
  assert.equal(published.displayName, "合成展示名");
  assert.equal(published.displayGrade, "2023级");
  assert.equal(published.displayCollege, "合成学院");
  assert.equal(published.displayMajor, "合成专业");
  assert.equal(published.revision, 0);
  assert.equal(published.photoStatus, "published");
  assert.ok(published.publicConsentAt instanceof Date);
  for (const key of [
    "portraitKey", "portraitThumbKey", "pendingPortraitKey", "pendingPortraitThumbKey",
  ]) {
    assert.equal(key in published, false);
  }

  const pending = await getOneAdmin(pendingEntryId);
  assert.ok(pending);
  assert.equal(pending.level, 2);
  assert.equal(pending.memberStatus, "honorary");
  assert.equal(pending.displayName, "待审展示名");
  assert.equal(pending.revision, 3);
  assert.equal(pending.photoStatus, "pending");
  assert.equal("portraitKey" in pending, false);
  assert.equal("pendingPortraitKey" in pending, false);

  const legacy = await getOneAdmin(legacyEntryId);
  assert.ok(legacy);
  assert.equal(legacy.level, null);
  assert.equal(legacy.memberStatus, null);
  assert.equal(legacy.photoStatus, "unsubmitted");
});

test("entry level, member status and revision are enforced by the database", async () => {
  const valid = await createUser("合法等级成员");
  const validEntry = await insertExtendedEntry(valid);
  const validRow = await entryRow(validEntry);
  assert.equal(validRow.level, 1);
  assert.equal(validRow.member_status, "serving");
  assert.equal(validRow.display_name, "合成展示名");
  assert.equal(validRow.revision, 0);

  for (const level of [0, 4]) {
    const userId = await createUser(`非法等级${level}`);
    await rejectsWithCode(
      () => query(
        "INSERT INTO hall_of_fame_entry (user_id, tag, status, level, member_status) VALUES ($1,'t','active',$2,'serving')",
        [userId, level],
      ),
      "23514",
    );
  }

  const missing = await createUser("组合缺失");
  await rejectsWithCode(
    () => query(
      "INSERT INTO hall_of_fame_entry (user_id, tag, status, level, member_status) VALUES ($1,'t','active',1,NULL)",
      [missing],
    ),
    "23514",
  );
  await rejectsWithCode(
    () => query(
      "INSERT INTO hall_of_fame_entry (user_id, tag, status, level, member_status) VALUES ($1,'t','active',NULL,'serving')",
      [missing],
    ),
    "23514",
  );

  const negative = await createUser("负版本");
  await rejectsWithCode(
    () => query(
      "INSERT INTO hall_of_fame_entry (user_id, tag, status, level, member_status, revision) VALUES ($1,'t','active',1,'serving',-1)",
      [negative],
    ),
    "23514",
  );

  const invalidStatus = await createUser("非法身份");
  await rejectsWithCode(
    () => query(
      "INSERT INTO hall_of_fame_entry (user_id, tag, status, level, member_status) VALUES ($1,'t','active',1,'other')",
      [invalidStatus],
    ),
    "22P02",
  );

  // 0039 的唯一索引：同一用户不能再有第二条成员记录。
  const duplicate = await createUser("重复成员");
  await insertLegacyEntry(duplicate);
  await rejectsWithCode(() => insertLegacyEntry(duplicate), "23505");

  // 合法三级/荣誉成员可以写入。
  const honorary = await createUser("荣誉成员");
  await query(
    "INSERT INTO hall_of_fame_entry (user_id, tag, status, level, member_status) VALUES ($1,'t','active',3,'honorary')",
    [honorary],
  );
});

test("milestone constraints, stable ordering and entry deletion protection", async () => {
  const userId = await createUser("履历成员");
  const entryId = await insertLegacyEntry(userId);
  const { rows: inducted } = await query(
    `INSERT INTO hall_of_fame_milestone
       (entry_id, event_type, from_level, to_level, achievement_year, event_year, reason)
     VALUES ($1, 'inducted', NULL, 1, 2020, 2021, '首次入选')
     RETURNING id`,
    [entryId],
  );
  const { rows: promoted } = await query(
    `INSERT INTO hall_of_fame_milestone
       (entry_id, event_type, from_level, to_level, achievement_year, event_year, reason)
     VALUES ($1, 'promoted', 1, 2, 2022, 2023, '进阶')
     RETURNING id`,
    [entryId],
  );

  const invalidMilestones: Array<[string, unknown[]]> = [
    ["promoted 缺少 from_level", [entryId, "promoted", null, 2, 2020, 2021, "缺少原等级"]],
    ["promoted from_level 等于 to_level", [entryId, "promoted", 1, 1, 2020, 2021, "同级进阶"]],
    ["inducted 带 from_level", [entryId, "inducted", 1, 2, 2020, 2021, "首次入选带原等级"]],
    ["等级越界", [entryId, "promoted", 0, 2, 2020, 2021, "非法等级"]],
    ["成绩年份过早", [entryId, "inducted", null, 1, 1989, 2021, "非法年份"]],
    ["入选年份过晚", [entryId, "inducted", null, 1, 2020, 2101, "非法年份"]],
    ["成绩年份晚于入选年份", [entryId, "inducted", null, 1, 2022, 2021, "年份倒置"]],
  ];
  for (const [name, values] of invalidMilestones) {
    await assert.rejects(
      () => query(
        `INSERT INTO hall_of_fame_milestone
           (entry_id, event_type, from_level, to_level, achievement_year, event_year, reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        values,
      ),
      (error: unknown) => {
        assert.equal(pgError(error)?.code, "23514", name);
        return true;
      },
    );
  }

  await rejectsWithCode(
    () => query(
      `INSERT INTO hall_of_fame_milestone
         (entry_id, event_type, from_level, to_level, achievement_year, event_year, reason)
       VALUES ($1,'inducted',NULL,1,2020,2021,'悬空履历')`,
      [randomUUID()],
    ),
    "23503",
  );
  await rejectsWithCode(
    () => query(
      `INSERT INTO hall_of_fame_milestone
         (entry_id, event_type, from_level, to_level, achievement_year, event_year, reason, created_by)
       VALUES ($1,'inducted',NULL,1,2020,2021,'悬空记录人',$2)`,
      [entryId, randomUUID()],
    ),
    "23503",
  );

  const { rows: ordered } = await query(
    "SELECT id FROM hall_of_fame_milestone WHERE entry_id = $1 ORDER BY event_year, created_at, id",
    [entryId],
  );
  assert.deepEqual(ordered.map((row) => row.id), [inducted[0].id, promoted[0].id]);
  const { rows: indexRows } = await query(
    "SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname='hall_of_fame_milestone_entry_order_idx'",
  );
  assert.equal(indexRows.length, 1);

  const protectedHistory = "hall_of_fame_milestone_entry_id_fkey";
  await rejectsWithCode(() => query("DELETE FROM hall_of_fame_entry WHERE id = $1", [entryId]), restrictViolationCode, protectedHistory);
  await rejectsWithCode(() => deleteHallOfFameEntry(entryId), restrictViolationCode, protectedHistory);
  await rejectsWithCode(() => withdrawHallOfFameApplication(userId), restrictViolationCode, protectedHistory);
  assert.equal((await query("SELECT count(*)::int AS count FROM hall_of_fame_entry WHERE id=$1", [entryId])).rows[0].count, 1);
});

test("addHallOfFameMilestone promotes members only along configured directions", async () => {
  const actorId = await createUser("晋级操作管理员");
  const promotedInput = (overrides: Partial<Parameters<typeof addHallOfFameMilestone>[2]> = {}) => ({
    eventType: "promoted" as const,
    fromLevel: 1 as const,
    toLevel: 2 as const,
    achievementYear: 2022,
    eventYear: 2023,
    reason: "省级一等奖",
    expectedRevision: 0,
    ...overrides,
  });
  const rejectsHall = (code: string) => (error: unknown) =>
    error instanceof HallEnrollmentError && error.code === code;

  // 一级 → 二级：member_status 保持不变，revision +1，写入 promoted 履历与审计。
  const memberId = await createUser("晋级成员");
  const entryId = await insertExtendedEntry(memberId); // level 1, serving, revision 0
  const promoted = await addHallOfFameMilestone(entryId, actorId, promotedInput());
  assert.equal(promoted.level, 2);
  assert.equal(promoted.memberStatus, "serving");
  assert.equal(promoted.revision, 1);

  const row = await entryRow(entryId);
  assert.equal(row.level, 2);
  assert.equal(row.member_status, "serving");
  assert.equal(row.revision, 1);

  const { rows: milestones } = await query(
    "SELECT event_type, from_level, to_level FROM hall_of_fame_milestone WHERE entry_id = $1 ORDER BY created_at, id",
    [entryId],
  );
  assert.equal(milestones.length, 1);
  assert.equal(milestones[0].event_type, "promoted");
  assert.equal(milestones[0].from_level, 1);
  assert.equal(milestones[0].to_level, 2);

  const { rows: audits } = await query(
    "SELECT action FROM hall_of_fame_audit_log WHERE entry_id = $1 AND action = 'promoted'",
    [entryId],
  );
  assert.equal(audits.length, 1);

  // 晋级缺少原等级 → INVALID_INPUT。
  const missingFromId = await insertExtendedEntry(await createUser("缺原等级成员"));
  await assert.rejects(
    () => addHallOfFameMilestone(missingFromId, actorId, promotedInput({ fromLevel: null })),
    rejectsHall("INVALID_INPUT"),
  );

  // 未定级成员不能晋级 → INVALID_STATE。
  const legacyId = await insertLegacyEntry(await createUser("未定级成员"));
  await assert.rejects(
    () => addHallOfFameMilestone(legacyId, actorId, promotedInput({ fromLevel: 1, toLevel: 2 })),
    rejectsHall("INVALID_STATE"),
  );

  // 原等级与当前等级不符 → VERSION_CONFLICT（并发语义）。
  const mismatchId = await insertExtendedEntry(await createUser("等级不符成员"));
  await assert.rejects(
    () => addHallOfFameMilestone(mismatchId, actorId, promotedInput({ fromLevel: 2, toLevel: 3 })),
    rejectsHall("VERSION_CONFLICT"),
  );

  // 已邀请的人杰可以改为天骄或地英，旧版本和相同等级都不能产生履历。
  const { rows: [invited] } = await query(
    `INSERT INTO hall_of_fame_entry (user_id, tag, status, level, member_status, revision)
     VALUES ($1, '三级成员', 'invited', 3, 'honorary', 0) RETURNING id`,
    [await createUser("三级成员")],
  );
  const adjust = (fromLevel: 1 | 2 | 3, toLevel: 1 | 2 | 3, expectedRevision: number) =>
    addHallOfFameMilestone(invited.id, actorId, promotedInput({ fromLevel, toLevel, expectedRevision }));
  assert.equal((await adjust(3, 1, 0)).level, 1);
  await assert.rejects(() => adjust(1, 3, 0), rejectsHall("VERSION_CONFLICT"));
  await assert.rejects(() => adjust(1, 1, 1), rejectsHall("INVALID_INPUT"));
  await adjust(1, 3, 1);
  await adjust(3, 2, 2);
  await adjust(2, 3, 3);
  await adjust(3, 2, 4);
  const updated = await adjust(2, 1, 5);
  assert.equal(updated.level, 1);
  assert.equal(updated.memberStatus, "honorary");
  assert.equal(updated.status, "invited");
  assert.equal(updated.revision, 6);
  assert.equal((await query("SELECT id FROM hall_of_fame_milestone WHERE entry_id = $1", [invited.id])).rowCount, 6);
  assert.equal((await query("SELECT id FROM hall_of_fame_audit_log WHERE entry_id = $1", [invited.id])).rowCount, 6);
});

test("photo request status, expected revision and one-pending-per-entry are enforced", async () => {
  const userId = await createUser("照片申请人");
  const entryId = await insertLegacyEntry(userId);
  const { rows: pending } = await query(
    `INSERT INTO hall_of_fame_photo_request (entry_id, applicant_id, photo_key, expected_revision)
     VALUES ($1,$2,'uploads/private/hall/one.jpg',0) RETURNING id, status, reviewed_at`,
    [entryId, userId],
  );
  assert.equal(pending[0].status, "pending");
  assert.equal(pending[0].reviewed_at, null);

  await rejectsWithCode(
    () => query(
      `INSERT INTO hall_of_fame_photo_request (entry_id, applicant_id, photo_key, expected_revision)
       VALUES ($1,$2,'uploads/private/hall/two.jpg',0)`,
      [entryId, userId],
    ),
    "23505",
  );

  await query(
    `UPDATE hall_of_fame_photo_request
     SET status='rejected', reviewer_id=$2, review_comment='合成驳回', reviewed_at=now()
     WHERE id=$1`,
    [pending[0].id, userId],
  );
  const { rows: replacement } = await query(
    `INSERT INTO hall_of_fame_photo_request (entry_id, applicant_id, photo_key, expected_revision)
     VALUES ($1,$2,'uploads/private/hall/three.jpg',1) RETURNING id`,
    [entryId, userId],
  );
  await query(
    `INSERT INTO hall_of_fame_photo_request (entry_id, applicant_id, photo_key, status, expected_revision)
     VALUES ($1,$2,'uploads/private/hall/old-approved.jpg','approved',1)`,
    [entryId, userId],
  );
  const { rows: withdrawn } = await query(
    `INSERT INTO hall_of_fame_photo_request (entry_id, applicant_id, photo_key, status, expected_revision)
     VALUES ($1,$2,'uploads/private/hall/withdrawn.jpg','withdrawn',1) RETURNING status`,
    [entryId, userId],
  );
  assert.equal(withdrawn[0].status, "withdrawn");
  await rejectsWithCode(
    () => query(
      `INSERT INTO hall_of_fame_photo_request (entry_id, applicant_id, photo_key, expected_revision)
       VALUES ($1,$2,'uploads/private/hall/four.jpg',1)`,
      [entryId, userId],
    ),
    "23505",
  );

  await rejectsWithCode(
    () => query(
      `INSERT INTO hall_of_fame_photo_request (entry_id, applicant_id, photo_key, expected_revision)
       VALUES ($1,$2,'uploads/private/hall/negative.jpg',-1)`,
      [entryId, userId],
    ),
    "23514",
  );
  await rejectsWithCode(
    () => query(
      `INSERT INTO hall_of_fame_photo_request (entry_id, applicant_id, photo_key, status, expected_revision)
       VALUES ($1,$2,'uploads/private/hall/bad-status.jpg','unknown',0)`,
      [entryId, userId],
    ),
    "22P02",
  );
  await rejectsWithCode(
    () => query(
      `INSERT INTO hall_of_fame_photo_request (entry_id, applicant_id, photo_key, expected_revision)
       VALUES ($1,$2,'uploads/private/hall/missing-entry.jpg',0)`,
      [randomUUID(), userId],
    ),
    "23503",
  );

  await rejectsWithCode(() => query("DELETE FROM hall_of_fame_entry WHERE id = $1", [entryId]), restrictViolationCode, "hall_of_fame_photo_request_entry_id_fkey");
  assert.equal((await query("SELECT count(*)::int AS count FROM hall_of_fame_entry WHERE id=$1", [entryId])).rows[0].count, 1);
  assert.equal(replacement.length, 1);
});

test("audit log rejects updates and deletes, and survives entry/user deletion", async () => {
  const userId = await createUser("审计成员");
  const entryId = await insertLegacyEntry(userId);
  const photoRequestId = randomUUID();
  const { rows: audit } = await query(
    `INSERT INTO hall_of_fame_audit_log
       (actor_id, entry_id, entry_user_id, action, before, after, photo_request_id)
     VALUES ($1,$2,$1,'update_bio','{"bio":"旧"}'::jsonb,'{"bio":"新"}'::jsonb,$3)
     RETURNING id`,
    [userId, entryId, photoRequestId],
  );
  const auditId = audit[0].id as string;

  await rejectsWithCode(() => query("UPDATE hall_of_fame_audit_log SET action='rewrite' WHERE id=$1", [auditId]), "P0001");
  await rejectsWithCode(
    () => query("UPDATE hall_of_fame_audit_log SET before='{\"bio\":\"改写\"}'::jsonb WHERE id=$1", [auditId]),
    "P0001",
  );
  await rejectsWithCode(() => query("DELETE FROM hall_of_fame_audit_log WHERE id=$1", [auditId]), "P0001");
  await rejectsWithCode(
    () => query("UPDATE hall_of_fame_audit_log SET entry_id=NULL WHERE id=$1", [auditId]),
    "P0001",
  );

  await deleteHallOfFameEntry(entryId);
  const { rows: retained } = await query(
    "SELECT entry_id, entry_user_id, action, before, after, photo_request_id FROM hall_of_fame_audit_log WHERE id=$1",
    [auditId],
  );
  assert.equal(retained.length, 1);
  assert.equal(retained[0].entry_id, null);
  assert.equal(retained[0].entry_user_id, userId);
  assert.equal(retained[0].action, "update_bio");
  assert.deepEqual(retained[0].before, { bio: "旧" });
  assert.deepEqual(retained[0].after, { bio: "新" });
  assert.equal(retained[0].photo_request_id, photoRequestId);

  await rejectsWithCode(() => query("UPDATE hall_of_fame_audit_log SET action='rewrite' WHERE id=$1", [auditId]), "P0001");

  // 用户删除：entry 级联删除，审计仍保留用户快照。
  const secondUserId = await createUser("被删用户");
  const secondEntryId = await insertLegacyEntry(secondUserId);
  const { rows: secondAudit } = await query(
    `INSERT INTO hall_of_fame_audit_log (actor_id, entry_id, entry_user_id, action)
     VALUES ($1,$2,$1,'insert') RETURNING id`,
    [secondUserId, secondEntryId],
  );
  await query('DELETE FROM "user" WHERE id=$1', [secondUserId]);
  const { rows: survived } = await query(
    "SELECT entry_id, entry_user_id FROM hall_of_fame_audit_log WHERE id=$1",
    [secondAudit[0].id],
  );
  assert.equal(survived.length, 1);
  assert.equal(survived[0].entry_id, null);
  assert.equal(survived[0].entry_user_id, secondUserId);
});

test("delete and withdrawal still work for entries without history", async () => {
  const deleteUser = await createUser("可删除成员");
  const deleteEntryId = await insertLegacyEntry(deleteUser);
  await deleteHallOfFameEntry(deleteEntryId);
  assert.equal((await query("SELECT 1 FROM hall_of_fame_entry WHERE id=$1", [deleteEntryId])).rows.length, 0);

  const withdrawUser = await createUser("可撤回成员");
  await insertLegacyEntry(withdrawUser);
  await withdrawHallOfFameApplication(withdrawUser);
  assert.equal((await query("SELECT 1 FROM hall_of_fame_entry WHERE user_id=$1", [withdrawUser])).rows.length, 0);

  const auditUser = await createUser("仅有审计的成员");
  const auditEntryId = await insertLegacyEntry(auditUser);
  await query(
    `INSERT INTO hall_of_fame_audit_log (actor_id, entry_id, entry_user_id, action)
     VALUES ($1,$2,$1,'delete')`,
    [auditUser, auditEntryId],
  );
  await deleteHallOfFameEntry(auditEntryId);
  assert.equal((await query("SELECT entry_id FROM hall_of_fame_audit_log WHERE entry_id IS NULL AND entry_user_id=$1", [auditUser])).rows.length, 1);
});
