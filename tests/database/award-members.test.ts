import { parseSearchQuery } from "@/lib/search";
import { searchPublicHallOfFame } from "@/server/repositories/profile-repository";
import { searchPublicAwards } from "@/server/repositories/award-gallery-repository";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { getDb } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { listAwardYearSummaries, listAwardCompetitionsByYear, listAwardsByCompetition, finalizeAwardCompetitionPage } from "@/server/repositories/award-gallery-repository";
import {
  addAwardMembers,
  createAwardWithMembers,
  deleteMyAward,
  getAwardForReviewById,
  getVisibleAwardById,
  listApprovedAwardsForGallery,
  listAwardsForReview,
  listAwardMembers,
  listAwardMembersForUser,
  listMyAwards,
  listVisibleAwards,
  removeAwardMember,
  reviewAward,
  updateMyAwardLevel,
} from "@/server/repositories/award-showcase-repository";

// Never read .env files or accept the application's DATABASE_URL as a fallback.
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

before(async () => {
  await setupPool.query(`CREATE DATABASE "${databaseName}"`);
  databaseCreated = true;
  process.env.DATABASE_URL = url.toString();
  process.env.PG_SSL = "false";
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

async function createUser(name: string, college: string, status = "active") {
  const id = randomUUID();
  await query('INSERT INTO "user" (id, name, email, college, status) VALUES ($1,$2,$3,$4,$5)',
    [id, name, `${id}@example.invalid`, college, status]);
  return id;
}

async function createCompetition() {
  const id = randomUUID();
  await query("INSERT INTO competition (id,slug,title,category,summary,department,status) VALUES ($1,$2,'奖状回归比赛','数学','测试','学院','registration_open')",
    [id, id]);
  return id;
}

test("layered awards explain the actual repository queries for concentrated and distributed fixtures", async (t) => {
  const owner = await createUser("合成查询计划上传者", "合成学院");
  const competitions = [await createCompetition(), await createCompetition()];
  await query("UPDATE competition SET competition_year=2047 WHERE id=ANY($1::uuid[])", [competitions]);
  const savedDb = getDb();
  const globals = globalThis as typeof globalThis & { __competitionPool?: Pool; __competitionDb?: unknown };
  const statements: Array<{ text: string; values: unknown[] }> = [];
  const plans: unknown[] = [];
  globals.__competitionDb = drizzle(globals.__competitionPool!, { schema, logger: {
    logQuery(text, values) { statements.push({ text, values }); },
  } });
  try {
    for (const distribution of ["concentrated", "distributed"]) {
      for (const size of [0, 10, 50, 200, 1000]) {
        await query("DELETE FROM award_certificate WHERE user_id=$1", [owner]);
        await query(`INSERT INTO award_certificate(user_id,competition_id,competition_title,status,award_level,image_url)
          SELECT $1,CASE WHEN $4::boolean AND n%2=0 THEN $3::text ELSE $2::text END,
            '合成查询计划证书','approved',CASE WHEN n%2=0 THEN '一等奖' ELSE '二等奖' END,'/synthetic.png'
          FROM generate_series(1,$5::integer) n`, [owner, competitions[0], competitions[1], distribution === "distributed", size]);
        await query("ANALYZE award_certificate");
        for (const operation of ["A", "B", "C"]) {
          statements.length = 0;
          if (operation === "A") {
            const result = await listAwardYearSummaries();
            assert.equal(result.years.find(row => row.year === 2047)?.certificateCount ?? 0, size);
          } else if (operation === "B") {
            assert.equal((await listAwardCompetitionsByYear(2047))?.certificateCount ?? 0, size);
          } else {
            const result = await listAwardsByCompetition({ year: 2047, competitionId: competitions[0], page: "1" });
            assert.ok((result?.awards.length ?? 0) <= 24);
          }
          // These SQL strings and bound values come from Drizzle's real execution,
          // not a separate handwritten approximation of the production queries.
          const actual = [...statements];
          assert.ok(actual.length > 0);
          for (const [index, statement] of actual.entries()) {
            const result = await query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + statement.text, statement.values);
            const plan = result.rows[0]["QUERY PLAN"];
            plans.push({ operation, distribution, certificates: size, queryIndex: index, plan });
            t.diagnostic(JSON.stringify({ evidence: "layered-awards-query-plan", operation, distribution, certificates: size, queryIndex: index,
              executionMs: plan[0]["Execution Time"], planningMs: plan[0]["Planning Time"], root: plan[0].Plan["Node Type"], returned: plan[0].Plan["Actual Rows"] }));
          }
        }
      }
    }
  } finally {
    globals.__competitionDb = savedDb;
    await query("DELETE FROM award_certificate WHERE user_id=$1", [owner]);
    await query("DELETE FROM competition WHERE id=ANY($1::uuid[])", [competitions]);
    await query('DELETE FROM "user" WHERE id=$1', [owner]);
    if (process.env.TEST_AWARD_QUERY_PLAN_FILE) await writeFile(process.env.TEST_AWARD_QUERY_PLAN_FILE, JSON.stringify(plans, null, 2));
  }
});


test("gallery aggregates and keyset pages cover 0/10/24/25/50/200/1000 public certificates without leaking private rows", async () => {
  const owner = await createUser("合成分页上传者", "合成学院");
  for (const size of [0, 10, 24, 25, 50, 200, 1000]) {
    const competitionId = await createCompetition();
    await query("UPDATE competition SET competition_year=2039,title='同名合成分页比赛' WHERE id=$1", [competitionId]);
    await query(`INSERT INTO award_certificate (id,user_id,competition_id,competition_title,award_level,image_url,status,display_order,created_at)
      SELECT gen_random_uuid(),$1,$2,'历史合成名称',CASE
        WHEN n%7=0 THEN '省级一等奖' WHEN n%5=0 THEN '国家级二等奖'
        WHEN n%3=0 THEN E' \\t ' ELSE '国家级一等奖' END,'/synthetic.png','approved',n%4,
        '2039-01-01'::timestamptz + (n%7)*interval '1 microsecond' FROM generate_series(1,$3::integer) n`, [owner, competitionId, size]);
    await query(`INSERT INTO award_certificate (user_id,competition_id,competition_title,image_url,status)
      VALUES ($1,$2,'私有合成证书','/private.png','pending'),($1,$2,'驳回合成证书','/private.png','rejected')`, [owner, competitionId]);
    const selection = { year: 2039, competitionId };
    if (!size) { assert.equal(await listAwardsByCompetition(selection), null); continue; }
    const expected = (await query(`SELECT id::text FROM award_certificate WHERE competition_id=$1 AND status='approved'
      ORDER BY CASE award_level WHEN '国家级一等奖' THEN 0 WHEN '省级一等奖' THEN 1
        WHEN '国家级二等奖' THEN 2 ELSE 3 END, display_order ASC, created_at DESC, id ASC`, [competitionId])).rows.map(r => r.id);
    const seen: string[] = []; let cursor: string | undefined; let lastPage;
    do {
      const page = await listAwardsByCompetition({ ...selection, cursor });
      assert.ok(page); assert.equal(page.certificateCount, size); assert.ok(page.awards.length <= 24);
      assert.equal(page.levels.reduce((n, level) => n + level.certificateCount, 0), size);
      assert.ok(page.awards.every(award => award.competitionTitle === "历史合成名称"));
      seen.push(...page.awards.map(a => a.id)); cursor = page.page.nextCursor ?? undefined; lastPage = page;
    } while (cursor);
    assert.deepEqual(seen, expected); assert.equal(new Set(seen).size, size);
    const lastFirst = lastPage!.awards[0].id;
    if (lastPage!.page.previousCursor) {
      const previous = await listAwardsByCompetition({ ...selection, cursor: lastPage!.page.previousCursor });
      assert.deepEqual(previous!.awards.map(a => a.id), expected.slice(Math.max(0, size - lastPage!.awards.length - 24), size - lastPage!.awards.length));
    }
    const firstPage = await listAwardsByCompetition(selection);
    if (firstPage?.page.nextCursor) {
      const revoked = firstPage.awards[0].id;
      await query("UPDATE award_certificate SET status='rejected' WHERE id=$1", [revoked]);
      const sparse = await finalizeAwardCompetitionPage(firstPage);
      assert.equal(sparse?.awards.length, 23);
      assert.equal(sparse?.page.nextCursor, firstPage.page.nextCursor);
      const next = await listAwardsByCompetition({ ...selection, cursor: firstPage.page.nextCursor });
      assert.equal(next?.awards[0].id, expected[24]);
      await query("UPDATE award_certificate SET status='approved' WHERE id=$1", [revoked]);
    }
    await query("UPDATE award_certificate SET status='rejected' WHERE id=$1", [lastFirst]);
    const final = await finalizeAwardCompetitionPage(lastPage!);
    assert.equal(final?.certificateCount ?? 0, size - 1);
    assert.ok(!final?.awards.some(a => a.id === lastFirst));
    assert.equal(await listAwardsByCompetition({ year: 2038, competitionId }), null);
    const a = await listAwardYearSummaries(); const b = await listAwardCompetitionsByYear(2039);
    assert.equal(a.years.find(y => y.year === 2039)!.certificateCount, b!.certificateCount);
  }
});

async function createReviewer() {
  return createUser("审核管理员", "教务处");
}

async function awardFixture(memberCount = 2) {
  const ownerId = await createUser("奖状上传者", "金融学院");
  const memberIds: string[] = [];
  for (let index = 1; index <= memberCount; index += 1) {
    memberIds.push(await createUser(`获奖成员${index}`, "会计学院"));
  }
  const competitionId = await createCompetition();
  const { id } = await createAwardWithMembers({
    userId: ownerId,
    competitionId,
    competitionTitle: "回归测试奖状",
    awardScope: "国家级",
    awardLevel: "一等奖",
    awardYear: 2025,
    imageUrl: "uploads/awards/fixture.png",
    imageThumbUrl: "uploads/awards/fixture-thumb.png",
    imageLargeUrl: "uploads/awards/fixture-large.png",
    memberIds,
  });
  return { id, ownerId, memberIds, competitionId };
}

async function memberRows(awardId: string) {
  const { rows } = await query(
    "SELECT id, user_id, status, source, added_by, verified_by, verified_at, removed_at FROM award_certificate_member WHERE award_certificate_id=$1",
    [awardId]);
  return rows as Array<{
    id: string; user_id: string; status: string; source: string; added_by: string | null;
    verified_by: string | null; verified_at: Date | null; removed_at: Date | null;
  }>;
}

async function certRow(awardId: string) {
  const { rows } = await query(
    "SELECT user_id, status, show_on_homepage, reviewer_id, review_comment, reviewed_at FROM award_certificate WHERE id=$1",
    [awardId]);
  return rows[0] as {
    user_id: string; status: string; show_on_homepage: boolean; reviewer_id: string | null;
    review_comment: string | null; reviewed_at: Date | null;
  };
}

function sortedNames(rows: Array<{ name: string }>) {
  return rows.map((row) => row.name).sort();
}

test("award review list and detail preserve the shared DTO, scope, order and pending roster", async () => {
  const first = await awardFixture(2), second = await awardFixture(0), outside = await awardFixture(0);
  await query("UPDATE award_certificate SET created_at='2033-01-01T00:00:00Z',display_order=7 WHERE id=$1", [first.id]);
  await query("UPDATE award_certificate_member SET status='removed' WHERE award_certificate_id=$1 AND user_id=$2", [first.id, first.memberIds[1]]);
  await query("UPDATE award_certificate_member SET created_at=CASE WHEN user_id=$2 THEN '2033-01-01'::timestamptz ELSE '2033-01-02'::timestamptz END WHERE award_certificate_id=$1", [first.id, first.ownerId]);
  await reviewAward(second.id, "approve", await createReviewer(), "合成审核通过");
  await query('UPDATE "user" SET image=\'/synthetic-user.png\' WHERE id=$1', [second.ownerId]);
  await query(`UPDATE award_certificate SET competition_id=$2,created_at='2033-02-01T00:00:00Z',show_on_homepage=true,
    image_large_url=NULL,award_year=NULL,award_level_text='合成奖级文案' WHERE id=$1`, [second.id, first.competitionId]);
  await query("UPDATE award_certificate SET status='rejected',created_at='2033-03-01T00:00:00Z' WHERE id=$1", [outside.id]);
  const expectedFirst = {
    id: first.id, userId: first.ownerId, userName: "奖状上传者", userImage: null,
    competitionId: first.competitionId, competitionTitle: "回归测试奖状", awardScope: "国家级", awardLevel: "一等奖",
    awardLevelText: null, awardYear: 2025, imageUrl: "/api/uploads?key=uploads%2Fawards%2Ffixture.png",
    imageLargeUrl: "/api/uploads?key=uploads%2Fawards%2Ffixture-large.png", status: "pending", showOnHomepage: false,
    reviewComment: null, displayOrder: 7, createdAt: "2033-01-01T00:00:00.000Z", memberNames: ["奖状上传者", "获奖成员1"],
  };
  const expectedSecond = {
    ...expectedFirst, id: second.id, userId: second.ownerId, userImage: "/synthetic-user.png", awardLevelText: "合成奖级文案", awardYear: null,
    imageLargeUrl: null, status: "approved", showOnHomepage: true, reviewComment: "合成审核通过", displayOrder: 0,
    createdAt: "2033-02-01T00:00:00.000Z", memberNames: ["奖状上传者"],
  };
  assert.deepEqual(await listAwardsForReview({ allowedCompetitionIds: [first.competitionId] }), [expectedSecond, expectedFirst]);
  assert.deepEqual(await getAwardForReviewById(first.id), expectedFirst);
  assert.deepEqual(await getAwardForReviewById(second.id), expectedSecond);
  assert.deepEqual(await listAwardsForReview({ allowedCompetitionIds: [first.competitionId], status: "pending" }), [expectedFirst]);
  assert.deepEqual(await listAwardsForReview({ allowedCompetitionIds: [first.competitionId], status: "approved" }), [expectedSecond]);
  assert.deepEqual(await listAwardsForReview({ allowedCompetitionIds: [first.competitionId], status: "rejected" }), []);
  assert.deepEqual(await listAwardsForReview({ allowedCompetitionIds: [] }), []);
  assert.equal(await getAwardForReviewById(randomUUID()), null);
});

test("award corrections preserve unchanged approval and only re-review actual changes", async () => {
  const input = { awardScope: "国家级", awardLevel: "一等奖", awardLevelText: null, awardYear: 2025 };
  for (const status of ["approved", "rejected", "pending"]) {
    const fixture = await awardFixture(0);
    await query("UPDATE award_certificate SET status=$2,show_on_homepage=$3,review_comment='保留审核痕迹',updated_at='2020-01-01' WHERE id=$1",
      [fixture.id, status, status === "approved"]);
    const before = (await query("SELECT * FROM award_certificate WHERE id=$1", [fixture.id])).rows[0];
    assert.equal(await updateMyAwardLevel(fixture.id, fixture.ownerId, input), false);
    assert.deepEqual((await query("SELECT * FROM award_certificate WHERE id=$1", [fixture.id])).rows[0], before);
    await assert.rejects(updateMyAwardLevel(fixture.id, randomUUID(), input), /无权/);
    assert.equal(await updateMyAwardLevel(fixture.id, fixture.ownerId, { ...input, awardLevel: "金奖" }), true);
    const after = (await query("SELECT * FROM award_certificate WHERE id=$1", [fixture.id])).rows[0];
    assert.equal(after.status, "pending");
    assert.equal(after.show_on_homepage, false);
    assert.equal(after.award_level, "金奖");
    assert.equal(after.review_comment, "保留审核痕迹");
    assert.equal(await getVisibleAwardById(fixture.id), null);
  }
  for (const patch of [{ awardScope: "省级" }, { awardYear: 2026 }, { awardLevelText: "特别贡献奖" }]) {
    const fixture = await awardFixture(0);
    await query("UPDATE award_certificate SET status='approved',show_on_homepage=true WHERE id=$1", [fixture.id]);
    assert.equal(await updateMyAwardLevel(fixture.id, fixture.ownerId, { ...input, ...patch }), true);
    assert.equal((await certRow(fixture.id)).status, "pending");
    assert.equal((await certRow(fixture.id)).show_on_homepage, false);
  }
  await assert.rejects(updateMyAwardLevel(randomUUID(), randomUUID(), input), /不存在/);
});

test("award classification migrations preserve historical facts and replay without changes", async () => {
  const client = await testPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`CREATE TEMP TABLE award_certificate (
      id integer PRIMARY KEY, award_level varchar(120), status text DEFAULT 'approved',
      updated_at timestamptz DEFAULT '2020-01-01') ON COMMIT DROP`);
    const historical = ["国家级一等奖", "省级 金奖", "世界级优胜奖", "特别贡献奖", "市级二等奖", "", null];
    for (const [id, level] of historical.entries()) {
      await client.query("INSERT INTO award_certificate(id,award_level) VALUES($1,$2)", [id, level]);
    }
    const files = ["0037_add_award_scope.sql", "0038_add_award_scope_required.sql", "0039_add_award_level_text.sql", "0040_add_award_year.sql"];
    const run = async () => {
      for (const file of files) await client.query(await readFile(new URL(`../../src/lib/db/migrations/${file}`, import.meta.url), "utf8"));
      return (await client.query("SELECT id,award_scope,award_level,award_level_text,award_year,status,updated_at FROM award_certificate ORDER BY id")).rows;
    };
    const rows = await run();
    assert.deepEqual(rows.map(row => [row.award_scope, row.award_level, row.award_level_text]), [
      ["国家级", "一等奖", "国家级一等奖"], ["省级", "金奖", "省级 金奖"], ["世界级", "优胜奖", "世界级优胜奖"],
      ["其他", "特别贡献奖", null], ["其他", "市级二等奖", null], ["其他", "其他", null], ["其他", "其他", null],
    ]);
    assert.ok(rows.every(row => row.award_year === null && row.status === "approved"));
    assert.deepEqual(await run(), rows);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
});

test("award upload validates every member inside the transaction and rolls back the certificate", async () => {
  const ownerId = await createUser("事务上传者", "金融学院");
  const competitionId = await createCompetition();
  const input = {
    userId: ownerId,
    competitionId,
    competitionTitle: "事务回滚奖状",
    awardScope: "国家级",
    awardLevel: "一等奖",
    awardYear: 2025,
    imageUrl: "uploads/awards/tx.png",
    imageThumbUrl: "uploads/awards/tx-thumb.png",
    imageLargeUrl: "uploads/awards/tx-large.png",
  };
  const countByCompetition = () => query(
    "SELECT count(*)::int AS n FROM award_certificate WHERE competition_id=$1", [competitionId]);

  // 不存在的成员 → 整单回滚，不留孤儿奖状。
  await assert.rejects(createAwardWithMembers({ ...input, memberIds: [randomUUID()] }), /部分成员账号不存在或已停用/);
  assert.equal((await countByCompetition()).rows[0].n, 0);

  // 已停用账号同样被拒绝。
  const disabledId = await createUser("已停用成员", "金融学院", "disabled");
  await assert.rejects(createAwardWithMembers({ ...input, memberIds: [disabledId] }), /部分成员账号不存在或已停用/);
  assert.equal((await countByCompetition()).rows[0].n, 0);

  // 后续添加成员沿用同一校验：失败不产生任何名单变化。
  const created = await createAwardWithMembers({ ...input, memberIds: [] });
  const rosterBefore = await listAwardMembers(created.id);
  assert.equal(rosterBefore.length, 1);
  await assert.rejects(addAwardMembers(created.id, [randomUUID(), disabledId], ownerId), /部分成员账号不存在或已停用/);
  assert.deepEqual(await listAwardMembers(created.id), rosterBefore);
});

test("upload success records owner as upload source and collaborators as owner_added, all pending", async () => {
  const { id, ownerId, memberIds } = await awardFixture(2);
  const rows = await memberRows(id);
  assert.equal(rows.length, 3);
  const byUser = new Map(rows.map((row) => [row.user_id, row]));
  assert.deepEqual(
    { source: byUser.get(ownerId)?.source, addedBy: byUser.get(ownerId)?.added_by },
    { source: "upload", addedBy: ownerId });
  for (const memberId of memberIds) {
    assert.equal(byUser.get(memberId)?.source, "owner_added");
    assert.equal(byUser.get(memberId)?.added_by, ownerId);
  }
  for (const row of rows) {
    assert.equal(row.status, "pending");
    assert.equal(row.verified_by, null);
    assert.equal(row.verified_at, null);
    assert.equal(row.removed_at, null);
  }
});

test("approval verifies the whole roster with reviewer stamps; rejection keeps members pending", async () => {
  const { id, ownerId, memberIds } = await awardFixture(2);
  const reviewerId = await createReviewer();
  await reviewAward(id, "approve", reviewerId, "名单核验通过");

  const approved = await certRow(id);
  assert.equal(approved.status, "approved");
  assert.equal(approved.reviewer_id, reviewerId);
  assert.equal(approved.review_comment, "名单核验通过");
  assert.ok(approved.reviewed_at);

  const rows = await memberRows(id);
  for (const row of rows) {
    assert.equal(row.status, "verified");
    assert.equal(row.verified_by, reviewerId);
    assert.ok(row.verified_at);
  }
  assert.deepEqual(rows.map((row) => row.user_id).sort(), [ownerId, ...memberIds].sort());

  const rejected = await awardFixture(1);
  await reviewAward(rejected.id, "reject", reviewerId, "材料不实");
  const rejectedCert = await certRow(rejected.id);
  assert.equal(rejectedCert.status, "rejected");
  assert.equal(rejectedCert.show_on_homepage, false);
  for (const row of await memberRows(rejected.id)) {
    assert.equal(row.status, "pending");
    assert.equal(row.verified_by, null);
    assert.equal(row.verified_at, null);
  }
});

test("changing an approved roster reverts the certificate to pending review and hides it publicly", async () => {
  const { id, ownerId, memberIds } = await awardFixture(2);
  const reviewerId = await createReviewer();
  await reviewAward(id, "approve", reviewerId, "首次通过");
  await query("UPDATE award_certificate SET show_on_homepage=true WHERE id=$1", [id]);

  assert.equal((await getVisibleAwardById(id))?.memberNames.length, 3);
  assert.ok((await listVisibleAwards()).some((award) => award.id === id));
  assert.ok((await listApprovedAwardsForGallery()).some((award) => award.id === id));

  const reviewedAtBefore = (await certRow(id)).reviewed_at;
  const newMemberId = await createUser("新获奖成员", "法学院");
  const roster = await addAwardMembers(id, [newMemberId], ownerId);
  assert.equal(roster.length, 4);

  // 奖状退回待审核并下墙，但保留上一次审核痕迹。
  const reverted = await certRow(id);
  assert.equal(reverted.status, "pending");
  assert.equal(reverted.show_on_homepage, false);
  assert.equal(reverted.reviewer_id, reviewerId);
  assert.equal(reverted.review_comment, "首次通过");
  assert.equal(reverted.reviewed_at?.getTime(), reviewedAtBefore?.getTime());

  assert.equal(await getVisibleAwardById(id), null);
  assert.ok(!(await listVisibleAwards()).some((award) => award.id === id));
  assert.ok(!(await listApprovedAwardsForGallery()).some((award) => award.id === id));

  // 新成员为 pending：成果页无感知，也不可读取成员名单；审核视图完整可见。
  assert.deepEqual(await listMyAwards(newMemberId), []);
  assert.deepEqual(await listMyAwards(memberIds[0]), []); // 复审中不计入已核验成员成果
  assert.equal(await listAwardMembersForUser(id, newMemberId, false), null);
  const reviewView = await getAwardForReviewById(id);
  assert.equal(reviewView?.status, "pending");
  assert.deepEqual([...(reviewView?.memberNames ?? [])].sort(),
    ["奖状上传者", "获奖成员1", "获奖成员2", "新获奖成员"].sort());
  // 已核验过的旧成员行保持 verified，等待下一次整体核验。
  const oldRow = (await memberRows(id)).find((row) => row.user_id === memberIds[0]);
  assert.equal(oldRow?.status, "verified");
});

test("removing a member soft-deletes and reverts; re-adding reactivates the same row", async () => {
  const { id, ownerId, memberIds } = await awardFixture(2);
  const reviewerId = await createReviewer();
  await reviewAward(id, "approve", reviewerId, "首次通过");

  const before = (await memberRows(id)).find((row) => row.user_id === memberIds[0]);
  const roster = await removeAwardMember(id, memberIds[0], ownerId);
  assert.deepEqual(roster.map((row) => row.userId).sort(), [ownerId, memberIds[1]].sort());

  const removed = (await memberRows(id)).find((row) => row.user_id === memberIds[0]);
  assert.equal(removed?.id, before?.id);
  assert.equal(removed?.status, "removed");
  assert.ok(removed?.removed_at);

  const reverted = await certRow(id);
  assert.equal(reverted.status, "pending");
  assert.equal(reverted.show_on_homepage, false);

  // 再次添加同一人：reactivate 同一行而不是新增一行。
  await addAwardMembers(id, [memberIds[0]], ownerId);
  const sameUserRows = (await memberRows(id)).filter((row) => row.user_id === memberIds[0]);
  assert.equal(sameUserRows.length, 1);
  assert.equal(sameUserRows[0].id, before?.id);
  assert.equal(sameUserRows[0].status, "pending");
  assert.equal(sameUserRows[0].removed_at, null);

  // 移除不在名单上的人不影响奖状状态（没有行被软删除就不退回审核）。
  await reviewAward(id, "approve", reviewerId, "复审通过");
  await removeAwardMember(id, await createUser("名单外成员", "法学院"), ownerId);
  assert.equal((await certRow(id)).status, "approved");

  // 复审通过后整份名单再次可见（可见即代表 approved 状态）。
  const visible = await getVisibleAwardById(id);
  assert.deepEqual([...(visible?.memberNames ?? [])].sort(), ["奖状上传者", "获奖成员1", "获奖成员2"].sort());
});

test("owner row is unremovable and non-owners cannot mutate the roster", async () => {
  const { id, ownerId, memberIds } = await awardFixture(1);
  const strangerId = await createUser("陌生人", "法学院");

  await assert.rejects(removeAwardMember(id, ownerId, ownerId), /上传者作为奖状成员不可移除/);
  await assert.rejects(addAwardMembers(id, [strangerId], strangerId), /无权操作该奖状记录/);
  await assert.rejects(removeAwardMember(id, memberIds[0], strangerId), /无权操作该奖状记录/);
  await assert.rejects(addAwardMembers(randomUUID(), [strangerId], ownerId), /奖状记录不存在/);
  await assert.rejects(removeAwardMember(randomUUID(), memberIds[0], ownerId), /奖状记录不存在/);

  const rows = await memberRows(id);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.status === "pending"));
});

test("listMyAwards shows members only after verification and hides removed members", async () => {
  const { id, ownerId, memberIds } = await awardFixture(2);
  const reviewerId = await createReviewer();

  // 待核验成员端完全无感知；上传者本人可见（含管理弹窗所需的 pending 名单）。
  assert.deepEqual(await listMyAwards(memberIds[0]), []);
  assert.deepEqual(await listMyAwards(memberIds[1]), []);
  const ownerPending = await listMyAwards(ownerId);
  assert.equal(ownerPending.length, 1);
  assert.equal(ownerPending[0].role, "owner");
  assert.deepEqual(sortedNames(ownerPending[0].members.map((member) => ({ name: member.name }))), ["奖状上传者", "获奖成员1", "获奖成员2"].sort());

  await reviewAward(id, "approve", reviewerId, "通过");
  const memberView = await listMyAwards(memberIds[0]);
  assert.equal(memberView.length, 1);
  assert.equal(memberView[0].role, "member");
  assert.equal(memberView[0].id, id);
  assert.deepEqual(sortedNames(memberView[0].members.map((member) => ({ name: member.name }))), ["奖状上传者", "获奖成员1", "获奖成员2"].sort());

  // 移除成员2并复审后，成员2彻底不可见，成员1名单同步收窄。
  await removeAwardMember(id, memberIds[1], ownerId);
  await reviewAward(id, "approve", reviewerId, "复审通过");
  assert.deepEqual(await listMyAwards(memberIds[1]), []);
  const memberViewAfter = await listMyAwards(memberIds[0]);
  assert.deepEqual(sortedNames(memberViewAfter[0].members.map((member) => ({ name: member.name }))), ["奖状上传者", "获奖成员1"].sort());
});

test("reviewing a non-pending certificate throws and leaves member rows untouched", async () => {
  const { id } = await awardFixture(2);
  const reviewerId = await createReviewer();
  await reviewAward(id, "approve", reviewerId, "首次通过");
  const before = (await memberRows(id)).map((row) => ({ ...row, verified_at: row.verified_at?.toISOString() ?? null }));

  await assert.rejects(reviewAward(id, "approve", await createReviewer(), "重复审核"), /Award certificate is not pending/);
  await assert.rejects(reviewAward(id, "reject", await createReviewer(), "重复驳回"), /Award certificate is not pending/);

  const cert = await certRow(id);
  assert.equal(cert.status, "approved");
  assert.equal(cert.reviewer_id, reviewerId);
  assert.equal(cert.review_comment, "首次通过");
  const afterRows = (await memberRows(id)).map((row) => ({ ...row, verified_at: row.verified_at?.toISOString() ?? null }));
  assert.deepEqual(afterRows, before);
});

test("listAwardMembersForUser exposes the roster only to owner, verified members and admins", async () => {
  const { id, ownerId, memberIds } = await awardFixture(2);
  const strangerId = await createUser("陌生人", "法学院");

  assert.equal(await listAwardMembersForUser(randomUUID(), ownerId, false), null);
  assert.equal(await listAwardMembersForUser(randomUUID(), ownerId, true), null);
  assert.equal(await listAwardMembersForUser(id, strangerId, false), null);
  assert.equal(await listAwardMembersForUser(id, memberIds[0], false), null);
  assert.equal((await listAwardMembersForUser(id, ownerId, false))?.length, 3);
  assert.equal((await listAwardMembersForUser(id, strangerId, true))?.length, 3);

  const reviewerId = await createReviewer();
  await reviewAward(id, "approve", reviewerId, "通过");
  assert.equal((await listAwardMembersForUser(id, memberIds[0], false))?.length, 3);
  assert.equal(await listAwardMembersForUser(id, strangerId, false), null);
  assert.equal((await listAwardMembersForUser(id, strangerId, true))?.length, 3);
});

test("public image candidates stay on selected records and preserve single-image history", async () => {
  const fixture = await awardFixture(0);
  const keys = ["thumb", "medium", "large"].map(size => `uploads/public/award/${fixture.competitionId}/${fixture.id}-${size}.webp`);
  await query("UPDATE award_certificate SET image_thumb_url=$2,image_url=$3,image_large_url=$4,show_on_homepage=true WHERE id=$1", [fixture.id, ...keys]);
  await reviewAward(fixture.id, "approve", await createReviewer(), "合成尺寸验证");
  const page = await listAwardsByCompetition({ year: 2025, competitionId: fixture.competitionId, page: "1" });
  const award = page!.awards.find(row => row.id === fixture.id)!;
  assert.deepEqual(award.imageSources?.map(source => source.maxDimension), [320, 960, 1920]);
  assert.ok(award.imageSources?.every(source => source.imageUrl.includes(fixture.id)));
  const detail = await getVisibleAwardById(fixture.id);
  const homepage = (await listVisibleAwards()).find(row => row.id === fixture.id);
  const gallery = (await listApprovedAwardsForGallery()).find(row => row.id === fixture.id);
  assert.ok(detail && homepage && gallery);
  assert.deepEqual(detail.imageSources, award.imageSources);
  assert.deepEqual(homepage.imageSources, award.imageSources);
  assert.match(detail.imageUrl, /-large\.webp$/);
  assert.match(homepage.imageUrl, /-thumb\.webp$/);
  assert.equal(gallery.imageUrl, homepage.imageUrl);
  assert.equal("imageLargeUrl" in homepage, false);
  assert.equal("imageSources" in gallery, false);
  for (const view of [detail, homepage, gallery]) {
    for (const field of ["status", "reviewComment", "reviewerId", "displayOrder", "showOnHomepage", "userImage"]) {
      assert.equal(field in view, false, field);
    }
  }
  assert.doesNotMatch(JSON.stringify(await listAwardCompetitionsByYear(2025)), /imageSources|imageUrl/);
  await query("UPDATE award_certificate SET image_thumb_url=NULL,image_large_url=NULL WHERE id=$1", [fixture.id]);
  assert.deepEqual((await getVisibleAwardById(fixture.id))?.imageSources?.map(source => source.maxDimension), [960]);
  await query("UPDATE award_certificate SET status='pending' WHERE id=$1", [fixture.id]);
  assert.equal(await getVisibleAwardById(fixture.id), null);
  assert.equal(await listAwardsByCompetition({ year: 2025, competitionId: fixture.competitionId, page: "1" }), null);
});

test("public detail separates invalid or absent records from a real database failure", async () => {
  assert.equal(await getVisibleAwardById("not-a-uuid"), null);
  assert.equal(await getVisibleAwardById(randomUUID()), null);
  await query("ALTER TABLE award_certificate RENAME TO unavailable_detail_award");
  try {
    assert.equal(await getVisibleAwardById("invalid"), null);
    await assert.rejects(getVisibleAwardById(randomUUID()));
  } finally {
    await query("ALTER TABLE unavailable_detail_award RENAME TO award_certificate");
  }
});

test("personal awards keep historical titles, hide unavailable links and separate verified recipients", async () => {
  const { ownerId, id, competitionId, memberIds } = await awardFixture(1);
  const other = await createUser("奖状上传者", "同名但无关联");
  await query("UPDATE competition SET competition_year=2024 WHERE id=$1", [competitionId]);
  const [pending] = await listMyAwards(ownerId);
  assert.equal(pending.competitionYear, 2024);
  assert.equal(pending.awardYear, 2025);
  assert.equal(pending.competitionHref, `/competitions/${competitionId}`);
  assert.deepEqual(await listMyAwards(other), []);
  await assert.rejects(deleteMyAward(other, id), /无权/);
  await reviewAward(id, "approve", await createReviewer(), "上传者私有备注");
  await query("INSERT INTO award_certificate_member(award_certificate_id,user_id,status,source) VALUES ($1,$2,'pending','owner_added')", [id, other]);
  const [recipient] = await listMyAwards(memberIds[0]);
  assert.equal(recipient.reviewComment, null);
  assert.ok(!recipient.members.some(member => member.userId === other));
  assert.ok((await listMyAwards(ownerId))[0].members.some(member => member.userId === other));
  assert.deepEqual(await listMyAwards(other), []);
  assert.equal((await listMyAwards(ownerId)).length, 1);
  await query("UPDATE competition SET status='archived' WHERE id=$1", [competitionId]);
  assert.equal((await listMyAwards(ownerId))[0].competitionHref, null);
  await query("UPDATE award_certificate SET competition_id='legacy-missing' WHERE id=$1", [id]);
  const [legacy] = await listMyAwards(ownerId);
  assert.equal(legacy.competitionTitle, "回归测试奖状");
  assert.equal(legacy.competitionYear, null);
  assert.equal(legacy.competitionHref, null);
});

test("public award search ranks the complete scope before paging and excludes private names and notes", async () => {
  const { ownerId, id, competitionId, memberIds } = await awardFixture(1);
  const other = await createCompetition();
  const search = (q: string, extra = "", scope = { year: 2050, competitionId }) =>
    searchPublicAwards(parseSearchQuery(new URLSearchParams("q=" + encodeURIComponent(q) + extra)), scope);
  await query("UPDATE competition SET title='同名合成赛事',competition_year=2050 WHERE id=ANY($1::uuid[])", [[competitionId, other]]);
  await query("UPDATE award_certificate SET award_year=2050,competition_title='ＡＢＣ   全域命中',display_order=999 WHERE id=$1", [id]);
  await query('UPDATE "user" SET name=$1 WHERE id=$2', ["已核验姓名", memberIds[0]]);
  assert.equal((await search("已核验姓名")).total, 0);
  await reviewAward(id, "approve", await createReviewer(), "检索不到的内部意见");
  await query(`INSERT INTO award_certificate(user_id,competition_id,competition_title,status,award_level,award_scope,award_level_text,image_url)
    SELECT $1,$2,'常规记录','approved','一等奖','国家级','常规奖','/fixture.png' FROM generate_series(1,400)`, [ownerId, competitionId]);
  await query(`INSERT INTO award_certificate(user_id,competition_id,competition_title,status,award_level,image_url)
    VALUES ($1,$2,'ＡＢＣ   全域命中','rejected','一等奖','/fixture.png'),($1,$3,'异场合成记录','approved','一等奖','/fixture.png')`,
    [ownerId, competitionId, other]);
  const unfiltered = await search("", "&page=21");
  assert.equal(unfiltered.total, 401);
  assert.deepEqual(unfiltered.items.map(hit => hit.item.id), [id]);
  const hit = await search("abc 全域命中");
  assert.equal(hit.total, 1);
  assert.equal(hit.items[0].score, 500);
  assert.equal(hit.items[0].item.id, id);
  assert.equal((await search("abc", "&mode=exact")).total, 0);
  assert.equal((await search("abc   全域命中", "&mode=exact")).total, 1);
  assert.equal((await search("已核验姓名")).total, 1);
  assert.equal((await search("检索不到的内部意见")).total, 0);
  assert.equal((await search("异场合成记录")).total, 0);
  assert.equal((await search("国家级一等奖")).total, 1);
  const all = await searchPublicAwards(parseSearchQuery(new URLSearchParams("q=同名合成赛事")), { year: 2050 });
  assert.equal(all.total, 402);
  assert.equal(new Set(all.items.map(hit => hit.item.id)).size, 20);
  const second = await searchPublicAwards(parseSearchQuery(new URLSearchParams("q=同名合成赛事&page=2")), { year: 2050 });
  assert.equal(new Set([...all.items, ...second.items].map(hit => hit.item.id)).size, 40);
  const filtered = await searchPublicAwards(parseSearchQuery(new URLSearchParams("q=abc")), { year: 2050, competitionId, excludeLevels: ["一等奖"] });
  assert.equal(filtered.total, 0);
  await query("UPDATE award_certificate SET status='pending' WHERE id=$1", [id]);
  assert.equal((await search("已核验姓名")).total, 0);
});

test("hall search scores only active public fields and never indexes an editorial override", async () => {
  const user = await createUser("公开显示名", "隐藏院系标记");
  await query("INSERT INTO user_profile(user_id,public_show_college_major,public_show_titles) VALUES ($1,false,false)", [user]);
  await query("INSERT INTO hall_of_fame_entry(user_id,status,tag,bio,admin_bio) VALUES ($1,'active','隐藏头衔标记','被替换的原简介','内部简介标记')", [user]);
  const search = (q: string) => searchPublicHallOfFame(parseSearchQuery(new URLSearchParams({ q })));
  for (const q of ["隐藏院系标记", "隐藏头衔标记", "内部简介标记", "被替换的原简介"]) assert.equal((await search(q)).total, 0);
  const hit = await search("公开显示名");
  assert.equal(hit.total, 1);
  assert.doesNotMatch(JSON.stringify(hit), /隐藏|内部简介|被替换/);
  await query("UPDATE hall_of_fame_entry SET admin_bio=null WHERE user_id=$1", [user]);
  assert.equal((await search("被替换的原简介")).total, 1);
  await query("UPDATE hall_of_fame_entry SET status='hidden' WHERE user_id=$1", [user]);
  assert.equal((await search("公开显示名")).total, 0);
});


// Optional local measurement. Keep timings diagnostic so slower CI machines do not change correctness.
if (process.env.TEST_HONOR_BENCHMARK === "1") test("honor search measures a complete 10000-row scope and refuses a partial result", async t => {
  const owner = await createUser("合成样本", "合成学院");
  const competitionId = await createCompetition();
  const insert = (count: number) => query(`INSERT INTO award_certificate(user_id,competition_id,competition_title,status,award_level,award_year,image_url)
    SELECT $1,$2,'合成数学竞赛','approved','一等奖',2026,'/fixture.png' FROM generate_series(1,$3::int)`, [owner, competitionId, count]);
  await insert(10_000);
  const search = () => searchPublicAwards(parseSearchQuery(new URLSearchParams("q=数")), { competitionId });
  const milliseconds = [];
  for (let i = 0; i <= 20; i++) {
    const start = performance.now();
    assert.equal((await search()).total, 10_000);
    milliseconds.push(Math.round(performance.now() - start));
  }
  const firstMs = milliseconds.shift();
  t.diagnostic(JSON.stringify({ firstMs, milliseconds, warmP95Ms: [...milliseconds].sort((a, b) => a - b)[18] }));
  await insert(10_001);
  await assert.rejects(search(), { code: "SEARCH_NOT_READY" });
});
