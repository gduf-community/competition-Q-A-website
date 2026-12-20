import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Pool, type PoolClient } from "pg";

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

const migrationsDir = new URL("../../src/lib/db/migrations/", import.meta.url);

async function migrationSql(name: string) {
  return readFile(new URL(name, migrationsDir), "utf8");
}

async function applyMigration(client: PoolClient, name: string) {
  await client.query("BEGIN");
  try {
    await client.query(await migrationSql(name));
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

function pgCode(error: unknown): string | undefined {
  let current = error as { code?: unknown; cause?: unknown } | null | undefined;
  while (current) {
    if (typeof current.code === "string") return current.code;
    current = current.cause as typeof current;
  }
  return undefined;
}

async function query(text: string, values: unknown[] = []) {
  return testPool.query(text, values);
}

before(async () => {
  await setupPool.query(`CREATE DATABASE "${databaseName}"`);
  databaseCreated = true;
  process.env.DATABASE_URL = url.toString();
  process.env.PG_SSL = "false";
  const client = await testPool.connect();
  try {
    const files = (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();
    // 只先应用 0000–0037，让本文件从“有旧记录的隔离库”开始。
    for (const file of files.filter((name) => name < "0038")) {
      await applyMigration(client, file);
    }
  } finally {
    client.release();
  }
});

after(async () => {
  await testPool.end();
  try {
    if (databaseCreated) await setupPool.query(`DROP DATABASE "${databaseName}"`);
  } finally {
    await setupPool.end();
  }
});

test("legacy database upgrades safely, preflight stops duplicates, failures roll back and replay is idempotent", async () => {
  const client = await testPool.connect();
  try {
    const userId = randomUUID();
    await query(
      'INSERT INTO "user" (id, name, email, college, status) VALUES ($1,$2,$3,$4,$5)',
      [userId, "旧名人堂成员", `${userId}@example.invalid`, "合成学院", "active"],
    );
    const { rows: oldRows } = await query(
      `INSERT INTO hall_of_fame_entry (user_id, tag, bio, admin_bio, status, display_order)
       VALUES ($1, '旧标签', '旧简介', '旧管理备注', 'active', 7)
       RETURNING id, created_at, updated_at`,
      [userId],
    );
    const oldEntryId = oldRows[0].id as string;
    const oldCreatedAt = oldRows[0].created_at as Date;
    const oldUpdatedAt = oldRows[0].updated_at as Date;

    // 0038 在事务内失败时必须整体回滚，不留下列/表/枚举。
    await client.query("BEGIN");
    await client.query(await migrationSql("0038_hall_of_fame_expand.sql"));
    await assert.rejects(() => client.query("SELECT 1/0"));
    await client.query("ROLLBACK");
    assert.equal(
      (await query(
        "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='hall_of_fame_entry' AND column_name='level'",
      )).rows.length,
      0,
    );
    assert.equal((await query("SELECT to_regclass('public.hall_of_fame_milestone') AS name")).rows[0].name, null);
    assert.equal((await query("SELECT 1 FROM pg_type WHERE typname='hall_of_fame_member_status'")).rows.length, 0);
    assert.equal(
      (await query("SELECT tag, bio, admin_bio, status, display_order FROM hall_of_fame_entry WHERE id=$1", [oldEntryId])).rows[0].tag,
      "旧标签",
    );

    // 正式应用 0038；旧记录保留，新字段为空，revision=0。
    await applyMigration(client, "0038_hall_of_fame_expand.sql");
    const legacy = (await query(
      `SELECT tag, bio, admin_bio, status, display_order, level, member_status,
              display_name, display_grade, display_college, display_major,
              portrait_key, pending_portrait_key, public_consent_at, revision
       FROM hall_of_fame_entry WHERE id=$1`,
      [oldEntryId],
    )).rows[0];
    assert.equal(legacy.tag, "旧标签");
    assert.equal(legacy.bio, "旧简介");
    assert.equal(legacy.admin_bio, "旧管理备注");
    assert.equal(legacy.status, "active");
    assert.equal(legacy.display_order, 7);
    assert.equal(legacy.level, null);
    assert.equal(legacy.member_status, null);
    assert.equal(legacy.display_name, null);
    assert.equal(legacy.display_grade, null);
    assert.equal(legacy.display_college, null);
    assert.equal(legacy.display_major, null);
    assert.equal(legacy.portrait_key, null);
    assert.equal(legacy.pending_portrait_key, null);
    assert.equal(legacy.public_consent_at, null);
    assert.equal(legacy.revision, 0);

    // 预检：重复 user_id 初始为空；缺字段预检能发现旧 active 成员。
    const duplicateSql = await migrationSql("preflight/hall_of_fame_duplicate_user.sql");
    const missingSql = await migrationSql("preflight/hall_of_fame_missing_fields.sql");
    const noDuplicate = await query(duplicateSql);
    assert.equal(noDuplicate.rows.length, 0);
    const missingBefore = await query(missingSql);
    const missingResult = Array.isArray(missingBefore) ? missingBefore[0] : missingBefore;
    assert.equal(missingResult.rows.length, 1);
    assert.equal(missingResult.rows[0].id, oldEntryId);

    // 人工补录后，缺字段预检应为空。
    await query(
      `UPDATE hall_of_fame_entry
       SET level=1, member_status='serving', display_name='补录姓名',
           portrait_key='uploads/private/hall/legacy.jpg', public_consent_at=now()
       WHERE id=$1`,
      [oldEntryId],
    );
    const missingAfter = await query(missingSql);
    const afterResult = Array.isArray(missingAfter) ? missingAfter[0] : missingAfter;
    assert.equal(afterResult.rows.length, 0);

    // 造重复 user_id；0039 必须整体失败、不建唯一索引。
    const { rows: duplicateRows } = await query(
      "INSERT INTO hall_of_fame_entry (user_id, tag, status, display_order) VALUES ($1, '重复成员', 'candidate', 8) RETURNING id",
      [userId],
    );
    const duplicateEntryId = duplicateRows[0].id as string;
    const duplicatePreflight = await query(duplicateSql);
    assert.equal(duplicatePreflight.rows.length, 1);
    assert.equal(duplicatePreflight.rows[0].user_id, userId);
    assert.equal(Number(duplicatePreflight.rows[0].entry_count), 2);

    await assert.rejects(
      () => applyMigration(client, "0039_hall_of_fame_unique_user.sql"),
      (error: unknown) => {
        assert.equal(pgCode(error), "P0001");
        return true;
      },
    );
    assert.equal((await query("SELECT to_regclass('public.hall_of_fame_entry_user_unique') AS name")).rows[0].name, null);
    assert.equal((await query("SELECT count(*)::int AS n FROM hall_of_fame_entry WHERE user_id=$1", [userId])).rows[0].n, 2);

    // 人工删除重复记录后重跑成功；旧记录和补录字段保持不变。
    await query("DELETE FROM hall_of_fame_entry WHERE id=$1", [duplicateEntryId]);
    await applyMigration(client, "0039_hall_of_fame_unique_user.sql");
    assert.notEqual(
      (await query("SELECT to_regclass('public.hall_of_fame_entry_user_unique') AS name")).rows[0].name,
      null,
    );
    const repaired = (await query(
      "SELECT tag, status, display_order, level, member_status, display_name, portrait_key, public_consent_at, revision FROM hall_of_fame_entry WHERE id=$1",
      [oldEntryId],
    )).rows[0];
    assert.equal(repaired.tag, "旧标签");
    assert.equal(repaired.status, "active");
    assert.equal(repaired.display_order, 7);
    assert.equal(repaired.level, 1);
    assert.equal(repaired.member_status, "serving");
    assert.equal(repaired.display_name, "补录姓名");
    assert.equal(repaired.revision, 0);

    // 0038/0039 重放均幂等。
    await applyMigration(client, "0038_hall_of_fame_expand.sql");
    await applyMigration(client, "0039_hall_of_fame_unique_user.sql");
    await applyMigration(client, "0050_hall_of_fame_honor_details.sql");
    await applyMigration(client, "0050_hall_of_fame_honor_details.sql");
    await applyMigration(client, "0056_hall_of_fame_member_number.sql");
    await applyMigration(client, "0056_hall_of_fame_member_number.sql");
    await applyMigration(client, "0058_drop_hall_of_fame_honor_title.sql");
    await applyMigration(client, "0058_drop_hall_of_fame_honor_title.sql");
    const hallHonorDetails = (await query(
      "SELECT tag, bio, award_project, member_number FROM hall_of_fame_entry WHERE id=$1",
      [oldEntryId],
    )).rows[0];
    assert.equal(hallHonorDetails.tag, "旧标签");
    assert.equal(hallHonorDetails.bio, "旧简介");
    assert.equal(hallHonorDetails.award_project, null);
    assert.equal(hallHonorDetails.member_number, null);
    await query("UPDATE hall_of_fame_entry SET member_number=$1 WHERE id=$2", ["25-01-001", oldEntryId]);
    assert.equal((await query("SELECT member_number FROM hall_of_fame_entry WHERE id=$1", [oldEntryId])).rows[0].member_number, "25-01-001");
    await assert.rejects(
      () => query("INSERT INTO hall_of_fame_entry (user_id, tag, status) VALUES ($1, '再次重复', 'candidate')", [userId]),
      (error: unknown) => {
        assert.equal(pgCode(error), "23505");
        return true;
      },
    );

    // 回退应用只保留数据：新增表/列/触发器/数据仍在，旧字段未被改写。
    const { rows: milestoneRows } = await query(
      `INSERT INTO hall_of_fame_milestone
         (entry_id, event_type, from_level, to_level, achievement_year, event_year, reason)
       VALUES ($1, 'inducted', NULL, 1, 2020, 2021, '补录入选')
       RETURNING id`,
      [oldEntryId],
    );
    const { rows: photoRows } = await query(
      `INSERT INTO hall_of_fame_photo_request (entry_id, applicant_id, photo_key, expected_revision)
       VALUES ($1,$2,'uploads/private/hall/request.jpg',0)
       RETURNING id`,
      [oldEntryId, userId],
    );
    const { rows: auditRows } = await query(
      `INSERT INTO hall_of_fame_audit_log
         (actor_id, entry_id, entry_user_id, action, before, after, photo_request_id)
       VALUES ($1,$2,$1,'backfill','{"level":null}'::jsonb,'{"level":1}'::jsonb,$3)
       RETURNING id`,
      [userId, oldEntryId, photoRows[0].id],
    );
    assert.equal((await query("SELECT count(*)::int AS n FROM hall_of_fame_milestone WHERE id=$1", [milestoneRows[0].id])).rows[0].n, 1);
    assert.equal((await query("SELECT count(*)::int AS n FROM hall_of_fame_photo_request WHERE id=$1", [photoRows[0].id])).rows[0].n, 1);
    assert.equal((await query("SELECT count(*)::int AS n FROM hall_of_fame_audit_log WHERE id=$1", [auditRows[0].id])).rows[0].n, 1);

    // 失败重试/回退演练：已有成员、履历、申请和审计后再次重放 0038/0039，数据不能丢。
    await applyMigration(client, "0038_hall_of_fame_expand.sql");
    await applyMigration(client, "0039_hall_of_fame_unique_user.sql");
    assert.equal((await query("SELECT count(*)::int AS n FROM hall_of_fame_entry WHERE id=$1", [oldEntryId])).rows[0].n, 1);
    assert.equal((await query("SELECT count(*)::int AS n FROM hall_of_fame_milestone WHERE id=$1", [milestoneRows[0].id])).rows[0].n, 1);
    assert.equal((await query("SELECT count(*)::int AS n FROM hall_of_fame_photo_request WHERE id=$1", [photoRows[0].id])).rows[0].n, 1);
    assert.equal((await query("SELECT count(*)::int AS n FROM hall_of_fame_audit_log WHERE id=$1", [auditRows[0].id])).rows[0].n, 1);

    const legacyAfterRollback = (await query(
      "SELECT tag, bio, admin_bio, status, display_order, revision FROM hall_of_fame_entry WHERE id=$1",
      [oldEntryId],
    )).rows[0];
    assert.equal(legacyAfterRollback.tag, "旧标签");
    assert.equal(legacyAfterRollback.bio, "旧简介");
    assert.equal(legacyAfterRollback.admin_bio, "旧管理备注");
    assert.equal(legacyAfterRollback.status, "active");
    assert.equal(legacyAfterRollback.display_order, 7);
    assert.equal(legacyAfterRollback.revision, 0);
    assert.equal((await query("SELECT 1 FROM hall_of_fame_entry WHERE id=$1", [oldEntryId])).rows.length, 1);
    assert.equal((await query("SELECT 1 FROM hall_of_fame_audit_log WHERE id=$1", [auditRows[0].id])).rows.length, 1);

    // 旧应用的旧字段查询仍可运行（不依赖新增列）。
    const oldAppView = await query(
      "SELECT id, user_id, tag, bio, admin_bio, status, display_order, created_at, updated_at FROM hall_of_fame_entry ORDER BY display_order",
    );
    assert.deepEqual(oldAppView.rows.map((row) => row.id), [oldEntryId]);
    assert.equal(oldAppView.rows[0].created_at.toISOString(), oldCreatedAt.toISOString());
    assert.equal(oldAppView.rows[0].updated_at.toISOString(), oldUpdatedAt.toISOString());
  } finally {
    client.release();
  }
});
