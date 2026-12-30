import { getCurrentPublication } from "@/server/repositories/competition-registration-history";
import { getAssetReferences, getPublicAssetVersion, resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { filterCurrentlyApprovedAwards, listApprovedAwardsForGallery } from "@/server/repositories/award-showcase-repository";
import { getDatabasePoolMetrics } from "@/lib/db/pool-metrics";
import { register } from "@/instrumentation";
import { generateDrizzleJson } from "drizzle-kit/api";
import * as awardSchema from "@/lib/db/schema/official-awards";
import { awardImportInput } from "@/lib/contracts/official-awards";
import { decryptAwardSource } from "@/lib/security/official-awards";
import { getOfficialAwardsCapabilities } from "@/server/permissions/official-awards-permissions";
import { parseOfficialAwardImport, persistOfficialAwardImport, awardSourceHash } from "@/server/services/official-awards-import-service";
import { getOfficialAwardImportPreview } from "@/server/repositories/official-awards-import-repository";
import { getOfficialAwardCandidates, patchOfficialAwardRow, commitOfficialAwards, changeOfficialAward, effectiveOfficialAward, listOfficialAwards, readOfficialAwards } from "@/server/repositories/official-awards-repository";
import { exportOfficialAwards } from "@/server/services/official-awards-export-service";
import { readOfficialAwardReport, officialAwardReportFile } from "@/server/repositories/official-awards-report-repository";
import * as XLSX from "xlsx";
import { listOldOfficialAwardSources } from "@/lib/storage/official-awards";
import { saveOfficialAwardSource } from "@/lib/storage/official-awards";
import { utimes, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { getDb } from "@/lib/db/client";
import { PUBLIC_COMPETITION_SUMMARY_FIELDS, toPublicCompetitionSummary } from "@/lib/contracts/public-portal";
import { getHomepagePortalData } from "@/server/repositories/homepage-repository";
import { pathToFileURL } from "node:url";
import { executeQuestionCommand } from "@/server/services/question-service";
import { tmpdir } from "node:os";
import path from "node:path";
import { clubsData } from "@/lib/data/clubs";
import { createClubContent, updateClubContent, updateClubAdminAssignment, validateClubImage, executeClubContentAction } from "@/server/services/club-content-service";
import { getAdminUserById, replaceUserRoleAssignments, updateAdminUser } from "@/server/repositories/user-repository";
import { getSessionCapabilities } from "@/lib/auth/session-capabilities";
import { getClubContentById, getClubContacts, listClubAdmins, listClubContents, listContentsForReview, submitClubContentForReview } from "@/server/repositories/club-repository";
import { createExperiencePost, updateExperiencePost, ExperienceConflictError } from "@/server/services/experience-post-service";
import { getMyExperiencePost, submitExperiencePost } from "@/server/repositories/experience-post-repository";
import { ClubForbiddenError, ClubStatusConflictError, ClubValidationError } from "@/server/errors/club-errors";
import { buildProtectedUserFields } from "@/lib/security/personal-data";
import { createCompetitionService, updateCompetitionService, changeCompetitionStatusService } from "@/server/services/competition-status-service";
import { createNoticeService, updateNoticeService, deleteNoticeService, NoticeMutationError } from "@/server/services/notice-service";
import { getNoticeById, getNoticeWriteState, updateNoticeRecord } from "@/server/repositories/notice-repository";
import { listCompetitions, listPublicCompetitionSummaries, listPublicCompetitionYears, countPublicCompetitions, getCompetitionById } from "@/server/repositories/competition-repository";
import { resolveRichTextContent, storeRichTextContent } from "@/server/services/rich-text-content-service";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile, mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { after, before, test, type TestContext } from "node:test";
import { Pool } from "pg";
import { searchPublicCompetitions, updateCompetitionInTransaction } from "@/server/repositories/competition-repository";
import { makeSearchProjection } from "@/lib/server/search-sql";
import { searchScoreSQL } from "@/lib/server/search-sql";
import { sql } from "drizzle-orm";
import { parseSearchQuery, searchInMemory } from "@/lib/search";
import { createQuestion, updateQuestion, searchPublicQuestions, listQuestionsByCompetition } from "@/server/repositories/question-repository";
import { search as adminSearch } from "@/lib/admin-search/search-service";
import { listAdminUsers } from "@/server/repositories/user-repository";
import { parseBoundedRegex, matchBoundedRegex, REGEX_LIMITS } from "@/lib/search-regex";
import { withPublicSearch, searchDeadline, SearchServiceError } from "@/lib/server/search-sql";
import { Readable } from "node:stream";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import sharp from "sharp";
import { migrateClubWorkflow } from "../../scripts/migrate-club-workflow";
import { saveUploadedFile } from "@/lib/storage/storage-driver";

import { bulkReviewApplicationsService, reviewApplicationService, submitApplicationService, updateApplicationService, withdrawApplicationService } from "@/server/services/application-service";
import { getApplicationDetailForUser, canUserDownloadRegistrationAttachment, type SubmitApplicationInput } from "@/server/repositories/application-repository";
import type { SessionUser } from "@/lib/auth/session";
import { resolveCurrentSessionUser } from "@/lib/auth/operator-session";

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
let storageRoot: string | undefined;

test("API startup observes the first non-awards query without opening a connection or double counting", async () => {
  assert.equal(getDatabasePoolMetrics(), null);
  const runtime = process.env.NEXT_RUNTIME;
  process.env.NEXT_RUNTIME = "nodejs";
  try {
    await register();
    assert.equal(getDatabasePoolMetrics()!.total, 0);
    assert.equal(getDatabasePoolMetrics()!.acquisition.count, 0);
    await countPublicCompetitions();
    const first = getDatabasePoolMetrics()!;
    assert.ok(first.acquisition.count > 0);
    await register();
    assert.deepEqual(getDatabasePoolMetrics(), first);
    await countPublicCompetitions();
    assert.equal(getDatabasePoolMetrics()!.acquisition.count, first.acquisition.count + 1);
    assert.equal(getDatabasePoolMetrics()!.acquisition.errors, 0);
  } finally {
    if (runtime === undefined) delete process.env.NEXT_RUNTIME;
    else process.env.NEXT_RUNTIME = runtime;
  }
});

test("public search: full SQL ranking, Unicode parity, hidden facets, pagination and stale projection guard", async () => {
  const rows = Array.from({ length: 150 }, (_, index) => ({
    id: randomUUID(), title: index === 101 ? "数学 建模" : "数学建模竞赛", category: "C++ [2026] 100%_!", department: "合成学院", status: "registration_open",
  }));
  rows.push({ id: randomUUID(), title: "hidden-only-search-token", category: "secret", department: "secret", status: "draft" });
  for (const row of rows) await testPool.query(`INSERT INTO competition(id,slug,title,category,summary,department,status,competition_year,search_text)
    VALUES($1::uuid,$1::text,$2,$3,'synthetic',$4,$5,9991,$6)`, [row.id, row.title, row.category, row.department, row.status, makeSearchProjection(row)]);
  const complete = [...await listPublicCompetitionSummaries({ year: 9991, limit: 100 }), ...await listPublicCompetitionSummaries({ year: 9991, limit: 100, offset: 100 })];
  const fields = [
    { key: "title", weight: 10, text: (item: typeof complete[number]) => item.title },
    { key: "category", weight: 5, text: (item: typeof complete[number]) => item.category },
    { key: "department", weight: 3, text: (item: typeof complete[number]) => item.department },
  ];
  const queryTimings: number[] = [];
  for (const q of ["数学 建模", "C++", "100%_!", "[2026]", "数学", "no-match", ""]) {
    const query = parseSearchQuery(new URLSearchParams({ q, pageSize: "50" }));
    const start = performance.now();
    const actual = await searchPublicCompetitions(query, { year: 9991 });
    queryTimings.push(performance.now() - start);
    const expected = searchInMemory({ kind: "complete", items: complete }, query, { fields, id: item => item.id, compare: () => 0 });
    assert.deepEqual(actual.items, expected.items);
    assert.equal(actual.total, expected.total);
  }
  const score = searchScoreSQL(sql`search_text`, parseSearchQuery(new URLSearchParams({ q: "数学 建模" })), fields);
  const plan = await getDb().execute(sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT id FROM competition
    WHERE status NOT IN ('draft','archived') AND competition_year=9991 AND ${score} > 0
    ORDER BY ${score} DESC, registration_start_at ASC NULLS LAST, id LIMIT 50`);
  console.log(JSON.stringify({ evidence: "search-fixture", rows: 150, repositoryMs: queryTimings, explain: plan.rows }));
  const first = await searchPublicCompetitions(parseSearchQuery(new URLSearchParams({ q: "数学 建模", pageSize: "50" })), { year: 9991 });
  assert.equal(first.items[0].item.id, rows[101].id); // Highest score beyond legacy page 1.
  const pages = await Promise.all([1, 2, 3, 4].map(page => searchPublicCompetitions(parseSearchQuery(new URLSearchParams({ q: "数学", page: String(page), pageSize: "50" })), { year: 9991 })));
  assert.equal(new Set(pages.flatMap(page => page.items.map(hit => hit.item.id))).size, 150);
  assert.deepEqual(pages.map(page => page.total), [150, 150, 150, 150]);
  assert.equal(pages[3].items.length, 0);
  const hidden = await searchPublicCompetitions(parseSearchQuery(new URLSearchParams({ q: "hidden-only-search-token" })), { year: 9991 });
  assert.equal(hidden.total, 0);
  assert.equal(hidden.years.find(year => year.year === 9991)?.total, 150);
  for (const [title, q] of [["ＣＵＭＣＭ", "cumcm"], ["İ ΣΟΣ", "İ ΣΟΣ"], ["e\u0301\u00a0数学", "é 数学"], ["a.b", "a.b"]]) {
    await getDb().transaction(tx => updateCompetitionInTransaction(tx, rows[0].id, { title }));
    const result = await searchPublicCompetitions(parseSearchQuery(new URLSearchParams({ q, mode: "exact" })), { year: 9991 });
    assert.equal(result.items[0]?.item.id, rows[0].id);
  }
  await testPool.query("UPDATE competition SET title='direct-edit' WHERE id=$1", [rows[0].id]);
  await assert.rejects(searchPublicCompetitions(parseSearchQuery(new URLSearchParams({ q: "direct-edit" })), { year: 9991 }), /回填/);
  await getDb().transaction(tx => updateCompetitionInTransaction(tx, rows[0].id, { title: "fixed-edit" }));
  assert.equal((await searchPublicCompetitions(parseSearchQuery(new URLSearchParams({ q: "fixed-edit" })), { year: 9991 })).total, 1);
});

test("question search: full scoped ranking, hidden counts, body metadata, partial writes and Unicode parity", async () => {
  const authorId = randomUUID();
  const competitions = [randomUUID(), randomUUID(), randomUUID()];
  await query('INSERT INTO "user"(id,name,email) VALUES ($1,\'合成作者\',$2)', [authorId, `${authorId}@example.invalid`]);
  for (const [index, id] of competitions.entries()) await query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES ($1,$2,'搜索测试','测试','测试','测试',$3)", [id,id,index === 2 ? "draft" : "registration_open"]);
  const records = [];
  for (let index = 0; index < 51; index++) {
    const record = await createQuestion({ competitionId: competitions[0], authorId, title: index === 50 ? "数学 建模" : "数学建模竞赛", body: "Ｃ＋＋ a.b 100%_! 😀".repeat(30) });
    assert.ok(record);
    await updateQuestion(record.id, { isPinned: index === 0, status: index === 1 ? "closed" : "open" });
    records.push(record);
  }
  await query("UPDATE question SET created_at='2026-01-01' WHERE competition_id=$1", [competitions[0]]);
  const hidden = await createQuestion({ competitionId: competitions[0], authorId, title: "hidden-question-only", body: "hidden-question-body" });
  await updateQuestion(hidden!.id, { status: "hidden" });
  await createQuestion({ competitionId: competitions[1], authorId, title: "other-competition-only", body: "数学 建模" });
  const complete = await listQuestionsByCompetition(competitions[0]);
  const fields = [{ key: "title", weight: 10, text: (item: typeof complete[number]) => item.title }, { key: "body", weight: 3, text: (item: typeof complete[number]) => item.body }];
  const compare = (a: typeof complete[number], b: typeof complete[number]) => Number(b.isPinned) - Number(a.isPinned) || Date.parse(b.createdAt) - Date.parse(a.createdAt);
  const times = [];
  for (const q of ["数学 建模", "C++", "a.b", "100%_!", "hidden-question-only", "other-competition-only", ""]) {
    const query = parseSearchQuery(new URLSearchParams({ q, pageSize: "50" }));
    const started = performance.now();
    const actual = await searchPublicQuestions(competitions[0], query);
    times.push(performance.now() - started);
    const expected = searchInMemory({ kind: "complete", items: complete }, query, { fields, id: item => item.id, compare });
    assert.deepEqual(actual, { ...expected, items: expected.items.map(hit => ({ ...hit, item: { ...hit.item, body: Array.from(hit.item.body).slice(0,180).join("") } })) });
  }
  assert.equal((await searchPublicQuestions(competitions[0], parseSearchQuery(new URLSearchParams({ q: "数学 建模" }))))!.items[0].item.id, records[50]!.id);
  const pages = await Promise.all([1,2,3,4].map(page => searchPublicQuestions(competitions[0], parseSearchQuery(new URLSearchParams({ page: String(page) })))));
  assert.equal(new Set(pages.flatMap(page => page!.items.map(hit => hit.item.id))).size, 51);
  assert.deepEqual(pages.map(page => page!.total), [51,51,51,51]);
  assert.equal(pages[3]!.items.length, 0);
  assert.equal((await searchPublicQuestions(competitions[0], parseSearchQuery(new URLSearchParams()), "closed"))!.total, 1);
  for (const id of [competitions[2], randomUUID()]) assert.equal(await searchPublicQuestions(id, parseSearchQuery(new URLSearchParams())), null);
  await updateQuestion(records[0]!.id, { title: "İ ΣΟΣ" });
  assert.equal((await searchPublicQuestions(competitions[0], parseSearchQuery(new URLSearchParams({ q: "İ ΣΟΣ", mode: "exact" }))))!.total, 1);
  await query("UPDATE question SET body='direct-question-edit' WHERE id=$1", [records[0]!.id]);
  await assert.rejects(searchPublicQuestions(competitions[0], parseSearchQuery(new URLSearchParams({ q: "direct-question-edit" }))), /回填/);
  await updateQuestion(records[0]!.id, { isPinned: false });
  assert.equal((await searchPublicQuestions(competitions[0], parseSearchQuery(new URLSearchParams({ q: "direct-question-edit" }))))!.total, 1);
  console.log(JSON.stringify({ evidence: "question-search-fixture", publicRows: 51, repositoryMs: times }));
});

test("admin search: target scopes, exact filters, caps, literal LIKE, masks and current multirole assignments", async () => {
  const a = await fixture(), b = await fixture();
  const questionA = await createQuestion({ competitionId: a.competitionId, authorId: a.applicantUserId!, title: "literal%_!search", body: "scoped-test" });
  const questionB = await createQuestion({ competitionId: b.competitionId, authorId: b.applicantUserId!, title: "literal%_!search", body: "scoped-test" });
  await updateQuestion(questionB!.id, { status: "closed" });
  const globalNotice = randomUUID();
  await query("INSERT INTO competition_notice(id,competition_id,title,content,created_by) VALUES ($1,NULL,'global scoped test','scoped-test',$2)", [globalNotice,a.applicantUserId]);
  const actor = async (role: SessionUser["role"], scope?: string) => {
    const id = randomUUID();
    await query('INSERT INTO "user"(id,name,email) VALUES ($1,\'搜索角色\',$2)', [id,`${id}@example.invalid`]);
    if (role !== "student_user") await query("INSERT INTO role_assignment(user_id,role,scope_type,competition_id,club_slug) VALUES ($1,$2,$3,$4,$5)", [id,role,scope ? "competition" : role === "club_admin" ? "club" : "global",scope ?? null,role === "club_admin" ? clubsData[0].id : null]);
    return (await resolveCurrentSessionUser(id))!;
  };
  const scoped = await actor("competition_admin",a.competitionId);
  const get = (user: SessionUser, keyword?: string, filters?: Record<string,string>, page=1, pageSize=20, target="questions") => adminSearch({target,keyword,filters,page,pageSize},user);
  for (const role of ["student_user","club_admin"] as const) await assert.rejects(get(await actor(role)), /Forbidden/);
  for (const role of ["super_admin","temporary_admin","business_admin","security_admin"] as const) {
    const current = await actor(role);
    assert.equal((await get(current,questionB!.id)).pagination.total,1);
    assert.equal((await get(current,questionB!.id,{status:"open"})).pagination.total,0);
    assert.equal((await get(current,questionB!.id,{competition_id:a.competitionId})).pagination.total,0);
  }
  assert.equal((await get(scoped,questionA!.id)).pagination.total,1);
  assert.equal((await get(scoped,questionB!.id)).pagination.total,0);
  assert.equal((await get(scoped,undefined,{competition_id:b.competitionId})).pagination.total,0);
  assert.equal((await get({...scoped,scopedCompetitionIds:[]})).pagination.total,0);
  assert.equal((await get(scoped,globalNotice,undefined,1,20,"notices")).pagination.total,0);
  const superUser = await actor("super_admin");
  assert.equal((await get(superUser,globalNotice,undefined,1,20,"notices")).pagination.total,1);
  assert.equal((await get(scoped,"%_!",{competition_id:a.competitionId})).pagination.total,1);
  assert.equal((await get(scoped,"%_!nomatch",{competition_id:a.competitionId})).pagination.total,0);
  const exact = await adminSearch({target:"questions",keyword:"literal%_!search",mode:"exact",page:1,pageSize:200,filters:{competition_id:a.competitionId}},scoped);
  assert.equal(exact.pagination.total,1);
  await assert.rejects(get(superUser,"literal%_!search",{rawSQL:"true"}), /筛选/);
  await assert.rejects(adminSearch({target:"constructor",page:1,pageSize:20},superUser), /Invalid search target/);
  await assert.rejects(get(superUser,undefined,undefined,1.5), /分页/);
  await query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES ($1,'analytics_viewer','global')", [scoped.id]);
  assert.equal((await get((await resolveCurrentSessionUser(scoped.id!))!,questionB!.id)).pagination.total,0);
  await query("UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1 AND role='competition_admin'", [scoped.id]);
  await assert.rejects(get((await resolveCurrentSessionUser(scoped.id!))!,questionA!.id), /Forbidden/);
  const security = await actor("security_admin");
  await query('UPDATE "user" SET name=\'普通ＣＵＭＣＭ\',status=\'pending_verification\' WHERE id=$1', [a.applicantUserId]);
  assert.ok((await listAdminUsers({keyword:"cumcm"})).some(user => user.id===a.applicantUserId));
  assert.ok((await listAdminUsers({keyword:"待驗證"})).some(user => user.id===a.applicantUserId));
  const email=(await query('SELECT email FROM "user" WHERE id=$1',[a.applicantUserId])).rows[0].email;
  const masked = await get(security,email,undefined,1,20,"users");
  assert.equal(masked.pagination.total,1); assert.ok(String(masked.data[0].email).includes("*"));
  assert.ok(!("password_hash" in masked.data[0]) && !("email_hash" in masked.data[0]));
  await assert.rejects(get(await actor("business_admin"),email,undefined,1,20,"users"), /Forbidden/);
  assert.equal((await get(security,email,undefined,2,20,"users")).pagination.total,1);
  assert.deepEqual((await get(security,email,undefined,2,20,"users")).data,[]);
  assert.equal((await get(security,email,{status:"disabled"},1,20,"users")).pagination.total,0);
  await query('INSERT INTO "user"(name,email,phone) SELECT \'同电话测试\',gen_random_uuid()::text||\'@example.invalid\',\'13800001111\' FROM generate_series(1,21)');
  const phones = await get(security,"13800001111",undefined,1,10,"users");
  const phones2 = await get(security,"13800001111",undefined,2,10,"users");
  assert.equal(phones.pagination.total,20); assert.equal(phones2.pagination.total,20);
  assert.equal(new Set([...phones.data,...phones2.data].map(row => row.id)).size,20);
  assert.deepEqual((await get(security,"13800001111",undefined,3,10,"users")).data,[]);
  const audits = (await query("SELECT keyword_masked,keyword_hash FROM admin_search_log WHERE admin_user_id=$1 AND keyword_type='email_exact'",[security.id])).rows;
  assert.ok(audits.length); assert.ok(audits.every(row => row.keyword_masked!==email && row.keyword_hash.length===64));
});

test("application list and export share literal keyword filters without widening PII scope", async () => {
  const { listApplicationsWithFilters, listApplicationsForExport } = await import("@/server/repositories/application-repository");
  const a = await fixture(), b = await fixture();
  await submitApplicationService(a,{id:a.applicantUserId}); await submitApplicationService(b,{id:b.applicantUserId});
  await query('UPDATE "user" SET name=\'literal%_!app\' WHERE id IN ($1,$2)',[a.applicantUserId,b.applicantUserId]);
  const filters={keyword:"%_!",competitionId:a.competitionId,allowedCompetitionIds:[a.competitionId]};
  assert.equal((await listApplicationsWithFilters(filters)).length,1);
  assert.equal((await listApplicationsForExport(filters)).length,1);
  assert.deepEqual(await listApplicationsWithFilters({...filters,keyword:"%_!none"}),[]);
  assert.deepEqual(await listApplicationsForExport({...filters,allowedCompetitionIds:[]}),[]);
});

test("teacher migration only converts untouched registrations and teacher grants cannot inherit admin access", async () => {
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  for (const [index, id] of ids.entries()) {
    await testPool.query(`INSERT INTO "user"(id,name,email,analytics_student_kind) VALUES($1,'测试老师',$2,$3)`,
      [id, id + "@example.invalid", index === 1 ? "student" : "teacher"]);
    await testPool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES ($1,'student_user','global')", [id]);
  }
  await testPool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES ($1,'business_admin','global')", [ids[2]]);
  const migration = await readFile(new URL("../../src/lib/db/migrations/0062_teacher_registrations.sql", import.meta.url), "utf8");
  await testPool.query(migration);
  await testPool.query(migration);
  assert.deepEqual((await resolveCurrentSessionUser(ids[0]))?.roles, ["teacher_user"]);
  assert.deepEqual((await resolveCurrentSessionUser(ids[1]))?.roles, ["student_user"]);
  assert.equal((await resolveCurrentSessionUser(ids[2]))?.role, "business_admin");
  await testPool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES ($1,'super_admin','global')", [ids[0]]);
  const actor = (await resolveCurrentSessionUser(ids[0]))!;
  assert.deepEqual(actor.roles, ["teacher_user"]);
  assert.equal(getSessionCapabilities(actor).canAccessDashboard, false);
  assert.equal(getSessionCapabilities(actor).canReadOfficialAwards, false);
  await assert.rejects(readOfficialAwardReport(actor, "summary", { dimension: "college" }), { code: "AWARD_SCOPE_DENIED" });
});

test("application read model preserves owner precedence, team email compatibility, DTO fields and grouped ordering", async () => {
  const { listApplicationsVisibleToUser, listApplicationsWithFilters } = await import("@/server/repositories/application-repository");
  const { formatAppDateTime } = await import("@/lib/date-time");
  const owner = await fixture();
  const otherOwned = { ...await fixture(), applicantUserId: owner.applicantUserId, email: owner.email };
  const hashed = await fixture(), legacy = await fixture(), cancelled = await fixture(), leaderOnly = await fixture();
  hashed.teamMembers![0].email = owner.email;
  cancelled.teamMembers![0].email = owner.email;
  const inputs = [owner, otherOwned, hashed, legacy, cancelled, leaderOnly];
  const records = [];
  for (const input of inputs) records.push(await submitApplicationService(input, { id: input.applicantUserId }));
  const [firstOwned, secondOwned, hashMember, legacyMember, cancelledMember, leaderMatch] = records;
  await query('UPDATE "user" SET name=\'本人读模型\',college=NULL,major=NULL,grade=NULL WHERE id=$1', [owner.applicantUserId]);
  await query('UPDATE "user" SET name=\'哈希申请人\',college=\'哈希学院\',major=\'哈希专业\',grade=\'2024\' WHERE id=$1', [hashed.applicantUserId]);
  await query('UPDATE "user" SET name=\'历史申请人\',college=\'历史学院\',major=\'历史专业\',grade=\'2025\' WHERE id=$1', [legacy.applicantUserId]);
  const cases = [
    { record: firstOwned, input: owner, title: "本人甲", status: "submitted", month: "01", submittedAt: null, reviewerId: null, note: null },
    { record: secondOwned, input: otherOwned, title: "本人乙", status: "approved", month: "02", submittedAt: "2026-02-01T01:02:00Z", reviewerId: owner.applicantUserId, note: "本人审核" },
    { record: hashMember, input: hashed, title: "哈希成员", status: "withdrawn", month: "06", submittedAt: "2026-06-01T03:04:00Z", reviewerId: owner.applicantUserId, note: "哈希审核" },
    { record: legacyMember, input: legacy, title: "历史成员", status: "rejected", month: "05", submittedAt: "2026-05-01T05:06:00Z", reviewerId: null, note: null },
    { record: cancelledMember, input: cancelled, title: "取消成员", status: "cancelled", month: "07", submittedAt: null, reviewerId: null, note: null },
    { record: leaderMatch, input: leaderOnly, title: "仅队长匹配", status: "submitted", month: "08", submittedAt: null, reviewerId: null, note: null },
  ];
  for (const item of cases) {
    await query("UPDATE competition SET title=$2 WHERE id=$1", [item.input.competitionId, item.title]);
    await query("UPDATE registration SET status=$2,updated_at=$3,submitted_at=$4,last_reviewed_by=$5,latest_review_comment=$6 WHERE registration_no=$1",
      [item.record.id, item.status, `2026-${item.month}-15T00:00:00Z`, item.submittedAt, item.reviewerId, item.note]);
  }
  await query("INSERT INTO registration_team_member(registration_id,name,sort_order,is_leader,email) SELECT id,'重复成员',90+idx,false,$2 FROM registration CROSS JOIN generate_series(1,2) idx WHERE registration_no=$1", [firstOwned.id, owner.email]);
  await query("UPDATE registration_team_member SET email=$2,email_hash=NULL WHERE registration_id=(SELECT id FROM registration WHERE registration_no=$1) AND member_role='member'", [legacyMember.id, owner.email]);
  await query("UPDATE registration_team_member SET email=$2,email_hash=NULL WHERE registration_id=(SELECT id FROM registration WHERE registration_no=$1) AND is_leader=true", [leaderMatch.id, owner.email]);
  const encrypted = (await query("SELECT email,email_hash FROM registration_team_member WHERE registration_id=(SELECT id FROM registration WHERE registration_no=$1) AND member_role='member'", [hashMember.id])).rows[0];
  assert.notEqual(encrypted.email, owner.email);
  assert.ok(encrypted.email_hash);
  const actual = await listApplicationsVisibleToUser({ userId: owner.applicantUserId!, email: `  ${owner.email.toUpperCase()}  ` });
  assert.deepEqual(actual, [
    { membershipSource: "legacy_manual", revisionNo: 1, teamId: null, teamVersion: null, id: secondOwned.id, competitionId: otherOwned.competitionId, competitionTitle: "本人乙", applicantName: "本人读模型", college: "-", major: "-", grade: "-", submittedAt: formatAppDateTime(new Date("2026-02-01T01:02:00Z")), mode: "team", status: "approved", reviewer: "本人读模型", note: "本人审核", accessRole: "owner", readOnly: false },
    { membershipSource: "legacy_manual", revisionNo: 1, teamId: null, teamVersion: null, id: firstOwned.id, competitionId: owner.competitionId, competitionTitle: "本人甲", applicantName: "本人读模型", college: "-", major: "-", grade: "-", submittedAt: "-", mode: "team", status: "submitted", reviewer: "-", note: "已提交，待审核。", accessRole: "owner", readOnly: false },
    { membershipSource: "legacy_manual", revisionNo: 1, teamId: null, teamVersion: null, id: hashMember.id, competitionId: hashed.competitionId, competitionTitle: "哈希成员", applicantName: "哈希申请人", college: "哈希学院", major: "哈希专业", grade: "2024", submittedAt: formatAppDateTime(new Date("2026-06-01T03:04:00Z")), mode: "team", status: "withdrawn", reviewer: "本人读模型", note: "哈希审核", accessRole: "team_member", readOnly: true },
    { membershipSource: "legacy_manual", revisionNo: 1, teamId: null, teamVersion: null, id: legacyMember.id, competitionId: legacy.competitionId, competitionTitle: "历史成员", applicantName: "历史申请人", college: "历史学院", major: "历史专业", grade: "2025", submittedAt: formatAppDateTime(new Date("2026-05-01T05:06:00Z")), mode: "team", status: "rejected", reviewer: "-", note: "审核未通过，请补充后重新提交。", accessRole: "team_member", readOnly: true },
  ]);
  assert.deepEqual(await listApplicationsVisibleToUser({ userId: owner.applicantUserId! }), actual.slice(0, 2));
  assert.deepEqual(await listApplicationsVisibleToUser({ userId: owner.applicantUserId!, email: "   " }), actual.slice(0, 2));
  assert.deepEqual(await listApplicationsVisibleToUser({ userId: randomUUID(), email: "absent@example.invalid" }), []);
  assert.deepEqual(await listApplicationsWithFilters({ applicantUserId: owner.applicantUserId, allowedCompetitionIds: [otherOwned.competitionId], status: "approved" }), actual.slice(0, 1));
  assert.deepEqual(await listApplicationsWithFilters({ applicantUserId: owner.applicantUserId, allowedCompetitionIds: [] }), []);
});

test("bounded regex: shared Unicode fixtures, whole-set SQL ranking, budgets, concurrency and actual cancellation recovery", async () => {
  const previous = process.env.SEARCH_REGEX_ENABLED;
  const queryFor = (q: string, page=1) => parseSearchQuery(new URLSearchParams({ q,mode:"regex",page:String(page),pageSize:"20" }),{allowRegex:true});
  try {
    delete process.env.SEARCH_REGEX_ENABLED;
    await assert.rejects(searchPublicCompetitions(queryFor("a"),{year:9990}), /未启用/);
    process.env.SEARCH_REGEX_ENABLED="true";
    const patterns=["", " ", "^$", "^数学[模数]{0,2}$", "a.b", "a\\.b", "a{0,2}", "^😀{1,2}$", "Σ", "İ", "Ｃ", "[😀数]{1,2}", "^a$", "\\[2026\\]", "100%_!", "\\\\", "\\$"];
    const texts=["", " ", "数学", "数学模数", "a.b", "a\nb", "\na", "a\n", "😀😀", "İ", "i", "Σ", "σ", "Ｃ", "C", "100%_!", "[2026]", "\\", "$"];
    for (const pattern of patterns) for (const text of texts) {
      const program=parseBoundedRegex(pattern);
      const result=await getDb().execute<{match:boolean}>(sql`SELECT regexp_like(${text} COLLATE "C",${program.postgres},'s') AS match`);
      assert.equal(result.rows[0].match,matchBoundedRegex(program,text),JSON.stringify({pattern,text}));
    }
    const rows=Array.from({length:51},(_,i)=>({id:randomUUID(),title:i===50?"math":"math-suffix",category:"x",department:"x"}));
    for (const row of rows) await query("INSERT INTO competition(id,slug,title,category,department,summary,status,competition_year,search_text) VALUES($1,$2,$3,$4,$5,'synthetic','registration_open',9990,$6)",[row.id,row.id,row.title,row.category,row.department,makeSearchProjection(row)]);
    const hidden=randomUUID();
    await query("INSERT INTO competition(id,slug,title,category,department,summary,status,competition_year) VALUES($1,$2,'hidden-regex-only','x','x','synthetic','draft',9990)",[hidden,hidden]);
    const complete=await listPublicCompetitionSummaries({year:9990,limit:100});
    const fields=[{key:"title",weight:10,text:(item:typeof complete[number])=>item.title},{key:"category",weight:5,text:(item:typeof complete[number])=>item.category},{key:"department",weight:3,text:(item:typeof complete[number])=>item.department}];
    for (const pattern of ["", "^math$", "math", "hidden-regex-only", "^$", " ", "nomatch"]) for (const page of [1,2,3,4]) {
      const q=queryFor(pattern,page), actual=await searchPublicCompetitions(q,{year:9990});
      const expected=searchInMemory({kind:"complete",items:complete},q,{fields,id:item=>item.id,compare:()=>0});
      assert.deepEqual(actual.items,expected.items); assert.equal(actual.total,expected.total);
    }
    const input=await fixture();
    const question=await createQuestion({competitionId:input.competitionId,authorId:input.applicantUserId!,title:"regex-visible",body:" "});
    const secret=await createQuestion({competitionId:input.competitionId,authorId:input.applicantUserId!,title:"hidden-regex-only",body:"x".repeat(16385)});
    await updateQuestion(secret!.id,{status:"hidden"});
    assert.equal((await searchPublicQuestions(input.competitionId,queryFor("hidden-regex-only")))!.total,0);
    assert.equal((await searchPublicQuestions(input.competitionId,queryFor(" ")))!.items[0].item.id,question!.id);
    await updateQuestion(question!.id,{body:"x".repeat(16385)});
    await assert.rejects(searchPublicQuestions(input.competitionId,queryFor("x")),e=>e instanceof SearchServiceError && e.code==="REGEX_CAPACITY_EXCEEDED");
    await query("DELETE FROM question WHERE competition_id=$1",[input.competitionId]);
    const worst={title:"a",body:"a".repeat(1000)};
    await query("INSERT INTO question(competition_id,author_id,title,body,search_text) SELECT $1,$2,$3,$4,$5 FROM generate_series(1,1000)",[input.competitionId,input.applicantUserId,worst.title,worst.body,makeSearchProjection(worst)]);
    const worstStart=performance.now();
    let worstOutcome="completed";
    try { assert.equal((await searchPublicQuestions(input.competitionId,queryFor(".{16}".repeat(3)+".{15}Z")))!.total,0); }
    catch(error) { if (!(error instanceof SearchServiceError) || error.code!=="REGEX_TIMEOUT") throw error; worstOutcome="cancelled"; }
    const worstMs=performance.now()-worstStart;
    const plan=await getDb().execute(sql`EXPLAIN (FORMAT JSON) SELECT id FROM question WHERE competition_id=${input.competitionId} AND status!='hidden' AND ${searchScoreSQL(sql`search_text`,queryFor(".{16}".repeat(3)+".{15}Z"),[{key:"title",weight:10},{key:"body",weight:3}])}>0 ORDER BY created_at DESC,id LIMIT 20`);
    const matcherStart=performance.now();
    assert.equal(matchBoundedRegex(parseBoundedRegex(".{16}".repeat(3)+".{15}Z"),"a".repeat(16384)),false);
    console.log(JSON.stringify({evidence:"regex-worst-admitted-fixture",rows:1000,rawBytes:1001000,states:64,repositoryMs:worstMs,outcome:worstOutcome,finiteMatcherMs:performance.now()-matcherStart,explain:plan.rows}));
    let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    const first=withPublicSearch(queryFor("a"),()=>gate), second=withPublicSearch(queryFor("a"),()=>gate);
    await assert.rejects(withPublicSearch(queryFor("a"),async()=>true), e=>e instanceof SearchServiceError && e.code==="REGEX_CAPACITY_EXCEEDED");
    release(); await Promise.all([first,second]);
    const timings:number[]=[];
    const memory:number[]=[];
    const started=performance.now();
    for (let attempt=0;attempt<100;attempt++) {
      const before=performance.now();
      await assert.rejects(withPublicSearch(queryFor("a"),()=>getDb().transaction(async tx=>{
        await searchDeadline(tx,queryFor("a"))();
        // Exercise PostgreSQL's real cancellation cheaply; one attempt uses the configured 500ms budget.
        if (attempt) await tx.execute(sql`SET LOCAL statement_timeout = '5ms'`);
        await tx.execute(sql`SELECT pg_sleep(2)`);
      })),e=>e instanceof SearchServiceError && e.code==="REGEX_TIMEOUT");
      timings.push(performance.now()-before);
      if (attempt%10===0) memory.push(process.memoryUsage().rss);
    }
    assert.equal((await query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND query='SELECT pg_sleep(2)' AND state='active'")).rows[0].n,0);
    const ordinary=performance.now(); await searchPublicCompetitions(parseSearchQuery(new URLSearchParams()),{year:9990});
    console.log(JSON.stringify({evidence:"bounded-regex-v1", parityCases:patterns.length*texts.length,limits:REGEX_LIMITS,cancellationMs:timings,nodeRSS:memory,resourceUsage:process.resourceUsage(),ordinaryRecoveryMs:performance.now()-ordinary,totalMs:performance.now()-started}));
  } finally {
    if (previous===undefined) delete process.env.SEARCH_REGEX_ENABLED; else process.env.SEARCH_REGEX_ENABLED=previous;
  }
});

before(async () => {
  await setupPool.query(`CREATE DATABASE "${databaseName}"`);
  databaseCreated = true;
  storageRoot = await mkdtemp(path.join(tmpdir(), "competition-regression-content-"));
  process.env.UPLOAD_STORAGE_DRIVER = "local";
  process.env.UPLOAD_LOCAL_DIR = storageRoot;
  process.env.DATABASE_URL = url.toString();
  process.env.PG_SSL = "false";
  process.env.PERSONAL_DATA_ENCRYPTION_KEY = "registration-regression-synthetic-key";
  process.env.AUTH_SECRET = "synthetic-registration-regression-secret-32-chars";
  process.env.AUTH_URL = "http://localhost:3000";
  const client = await testPool.connect();
  try {
    const directory = new URL("../../src/lib/db/migrations/", import.meta.url);
    const files = (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort();
    // Exercise fresh and repeated SQL in isolation. Production uses the migration ledger.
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
    if (storageRoot) {
      const resolved = path.resolve(storageRoot);
      if (path.dirname(resolved) !== path.resolve(tmpdir()) || !path.basename(resolved).startsWith("competition-regression-content-")) throw new Error("Unexpected storage cleanup target");
      await rm(resolved, { recursive: true, force: true });
    }
  }
});

async function query(text: string, values: unknown[] = []) {
  return testPool.query(text, values);
}

test("hall of fame 189 candidate search limits ordinary results and escapes SQL patterns", async () => {
  const { searchHallOfFameCandidates } = await import("@/server/repositories/hall-of-fame-repository");
  const name = `同名${randomUUID()}`;
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const [exact, same, wildcard, disabled] = ids;
  for (const [index, id] of ids.entries()) {
    await query('INSERT INTO "user"(id,name,email,grade,college,major,status) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [id, name + (id === wildcard ? "%_!" : ""), `${id}@example.invalid`, String(2020 + index), "合成学院", "合成专业", id === disabled ? "disabled" : "active"]);
  }
  await query(`INSERT INTO "user"(name,email) SELECT $1||idx,$2||idx||'@example.invalid'
    FROM generate_series(1,25) idx`, [name, randomUUID()]);
  const matches = await searchHallOfFameCandidates(name);
  assert.equal(matches.length, 20);
  assert.deepEqual(matches.map((row) => row.id), (await searchHallOfFameCandidates(name)).map((row) => row.id));
  assert.deepEqual(matches.slice(0, 2).map((row) => row.id).sort(), [exact, same].sort());
  assert.equal(new Set(matches.slice(0, 2).map((row) => row.grade)).size, 2);
  assert.ok(!matches.some((row) => row.id === disabled));
  assert.deepEqual(Object.keys(matches[0]).sort(), ["alreadyInvited", "college", "grade", "id", "major", "name"]);
  assert.deepEqual((await searchHallOfFameCandidates(name + "%_!")).map((row) => row.id), [wildcard]);
  assert.deepEqual(await searchHallOfFameCandidates("合成'%_!"), []);
});

test("hall of fame 189 invite and audit are atomic even when two administrators race", async () => {
  const { createHallOfFameEntry, searchHallOfFameCandidates } = await import("@/server/repositories/hall-of-fame-repository");
  const { adminHallOfFameEntrySchema } = await import("@/lib/contracts/hall-of-fame");
  const [member, disabled, legacy, rollback, actor, secondActor, blockedActor] = Array.from({ length: 7 }, () => randomUUID());
  for (const id of [member, disabled, legacy, rollback, actor, secondActor, blockedActor]) {
    await query('INSERT INTO "user"(id,name,email,college,status) VALUES($1,$2,$3,$4,$5)',
      [id, id, `${id}@example.invalid`, "合成学院", id === disabled ? "disabled" : "active"]);
  }
  const body = {
    userId: member, level: 2 as const, memberStatus: "serving" as const,
    achievementYear: 2024, eventYear: 2025, inductionReason: "合成入选理由",
  };
  await assert.rejects(createHallOfFameEntry({ ...body, userId: disabled }, actor), { code: "NOT_FOUND" });
  const race = await Promise.allSettled([createHallOfFameEntry(body, actor), createHallOfFameEntry(body, secondActor)]);
  const saved = race.find((result) => result.status === "fulfilled");
  assert.ok(saved);
  assert.equal(race.find((result) => result.status === "rejected")?.reason.code, "ALREADY_INVITED");
  assert.equal(race.filter((result) => result.status === "fulfilled").length, 1);
  const entry = adminHallOfFameEntrySchema.parse(saved.value);
  assert.equal(entry.status, "invited");
  assert.equal(entry.displayCollege, "合成学院");
  assert.equal((await searchHallOfFameCandidates(member))[0]?.alreadyInvited, true);
  const histories = await query("SELECT event_type,achievement_year,event_year FROM hall_of_fame_milestone WHERE entry_id=$1", [entry.id]);
  assert.deepEqual(histories.rows, [{ event_type: "inducted", achievement_year: 2024, event_year: 2025 }]);
  assert.equal((await query("SELECT id FROM hall_of_fame_audit_log WHERE entry_id=$1", [entry.id])).rowCount, 1);

  // Crash only audit insertion so the earlier entry and milestone must roll back.
  await query(`ALTER TABLE hall_of_fame_audit_log ADD CONSTRAINT hall_invite_test_failed_audit CHECK (actor_id <> '${blockedActor}'::uuid)`);
  try {
    await assert.rejects(createHallOfFameEntry({ ...body, userId: rollback }, blockedActor), /hall_invite_test_failed_audit|Failed query/);
  } finally {
    await query("ALTER TABLE hall_of_fame_audit_log DROP CONSTRAINT hall_invite_test_failed_audit");
  }
  assert.equal((await query("SELECT id FROM hall_of_fame_entry WHERE user_id=$1", [rollback])).rowCount, 0);
  const old = await createHallOfFameEntry({ email: `${legacy}@example.invalid`, status: "candidate", tag: "合成标签" }, actor);
  assert.equal(old.status, "candidate");
  assert.equal(old.level, null);
  assert.equal((await query("SELECT id FROM hall_of_fame_milestone WHERE entry_id=$1", [old.id])).rowCount, 0);
});

function observePoolQueries(t: TestContext) {
  const pool = getDb().$client as Pool;
  const execute = pool.query.bind(pool) as (...args: unknown[]) => Promise<{ rows: unknown[] }>;
  const observed: { text: string; values: unknown[]; rowCount: number }[] = [];
  t.mock.method(pool, "query", (async (...args: unknown[]) => {
    const result = await execute(...args);
    const input = args[0] as string | { text: string; values?: unknown[] };
    observed.push({ text: typeof input === "string" ? input : input.text,
      values: (args[1] ?? (typeof input === "string" ? [] : input.values) ?? []) as unknown[], rowCount: result.rows.length });
    return result;
  }) as Pool["query"]);
  return observed;
}

test("club content collections keep 1000 complete rows and reject overflow before body hydration", async t => {
  const input = await fixture();
  const slug = `bounded-content-${randomUUID()}`;
  t.after(() => query("DELETE FROM club_content WHERE club_slug=$1", [slug]));
  await query(`INSERT INTO club_content(club_slug,author_id,content_type,title,content,status,created_at,updated_at)
    SELECT $1,$2,'announcement','边界内容-'||n,'<p>完整正文-'||n||'</p>','published',
      '2030-01-01'::timestamptz+n*interval '1 second','2030-01-01'::timestamptz+n*interval '1 second'
    FROM generate_series(1,1000) n`, [slug, input.applicantUserId]);
  const observed = observePoolQueries(t);
  const contents = await listClubContents(slug, "announcement", "published");
  const review = await listContentsForReview(slug, "published");
  assert.equal(contents.length, 1000); assert.equal(review.length, 1000);
  assert.equal(contents[0].title, "边界内容-1000"); assert.equal(contents[999].title, "边界内容-1");
  assert.equal(contents[0].content, "<p>完整正文-1000</p>");
  assert.equal(review[0].title, "边界内容-1"); assert.equal(review[999].title, "边界内容-1000");
  await query(`INSERT INTO club_content(club_slug,author_id,content_type,title,content,status)
    VALUES($1,$2,'announcement','超限内容','不能读取的正文','published')`, [slug, input.applicantUserId]);
  // Hydration of any selected row would fail before producing the required collection error.
  await query("UPDATE club_content SET content_storage_key='invalid-body-reference' WHERE club_slug=$1", [slug]);
  for (const read of [() => listClubContents(slug, "announcement", "published"), () => listContentsForReview(slug, "published")]) {
    await assert.rejects(read(), error => error instanceof ClubValidationError && error.status === 413 && error.code === "COLLECTION_LIMIT_EXCEEDED");
  }
  assert.equal(observed.length, 4);
  for (const statement of observed) {
    const limit = statement.text.match(/\blimit\s+\$(\d+)/i);
    assert.ok(limit, "the actual PostgreSQL collection query must have a SQL limit");
    assert.equal(statement.values[Number(limit[1]) - 1], 1001);
    assert.ok(statement.rowCount <= 1001);
  }
});

test("club administrator collections keep 1000 complete decrypted rows and reject overflow", async t => {
  const slug = `bounded-admins-${randomUUID()}`;
  const email = "bounded-admin@example.invalid";
  const protectedEmail = buildProtectedUserFields({ email });
  const prefix = randomUUID();
  t.after(async () => {
    await query("DELETE FROM role_assignment WHERE club_slug=$1", [slug]);
    await query('DELETE FROM "user" WHERE email LIKE $1', [`${prefix}%`]);
  });
  const members = await query(`INSERT INTO "user"(name,email,email_ciphertext)
    SELECT '边界管理员-'||n,$1||n||'@example.invalid',$2 FROM generate_series(1,1000) n RETURNING id`, [prefix, protectedEmail.emailCiphertext]);
  await query(`INSERT INTO role_assignment(user_id,role,scope_type,club_slug)
    SELECT id,'club_admin','club',$2 FROM unnest($1::uuid[]) AS members(id)`, [members.rows.map(row => row.id), slug]);
  const observed = observePoolQueries(t);
  const admins = await listClubAdmins(slug);
  assert.equal(admins.length, 1000); assert.equal(new Set(admins.map(row => row.userId)).size, 1000);
  assert.ok(admins.every(row => row.userEmail === email));
  const extra = await query('INSERT INTO "user"(name,email) VALUES (\'超限管理员\',$1) RETURNING id', [`${prefix}1001@example.invalid`]);
  await query("INSERT INTO role_assignment(user_id,role,scope_type,club_slug) VALUES($1,'club_admin','club',$2)", [extra.rows[0].id, slug]);
  await assert.rejects(listClubAdmins(slug), error => error instanceof ClubValidationError && error.status === 413 && error.code === "COLLECTION_LIMIT_EXCEEDED");
  assert.equal(observed.length, 2);
  for (const statement of observed) {
    const limit = statement.text.match(/\blimit\s+\$(\d+)/i);
    assert.ok(limit, "the actual PostgreSQL administrator query must have a SQL limit");
    assert.equal(statement.values[Number(limit[1]) - 1], 1001);
    assert.ok(statement.rowCount <= 1001);
  }
});

test("club contact collections keep 50 complete rows and reject historical overflow", async t => {
  const slug = `bounded-contacts-${randomUUID()}`;
  t.after(() => query("DELETE FROM club_contact WHERE club_slug=$1", [slug]));
  await query(`INSERT INTO club_contact(club_slug,contact_type,label,value,display_order)
    SELECT $1,'email','联系人-'||n,'contact-'||n||'@example.invalid',n FROM generate_series(1,50) n`, [slug]);
  const observed = observePoolQueries(t);
  const contacts = await getClubContacts(slug);
  assert.equal(contacts.length, 50); assert.equal(contacts[0].label, "联系人-1"); assert.equal(contacts[49].label, "联系人-50");
  await query("INSERT INTO club_contact(club_slug,contact_type,value,display_order) VALUES($1,'email','overflow@example.invalid',51)", [slug]);
  await assert.rejects(getClubContacts(slug), error => error instanceof ClubValidationError && error.status === 413 && error.code === "COLLECTION_LIMIT_EXCEEDED");
  assert.equal(observed.length, 2);
  for (const statement of observed) {
    const limit = statement.text.match(/\blimit\s+\$(\d+)/i);
    assert.ok(limit, "the actual PostgreSQL contact query must have a SQL limit");
    assert.equal(statement.values[Number(limit[1]) - 1], 51);
    assert.ok(statement.rowCount <= 51);
  }
});

async function fixture(): Promise<SubmitApplicationInput> {
  const userId = randomUUID();
  const competitionId = randomUUID();
  const email = `${userId}@example.invalid`;
  await query('INSERT INTO "user" (id,name,email,student_no,college,major,grade,phone) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [userId, "账号姓名", email, "202600001", "金融学院", "金融学", "2026", "13800000000"]);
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

test("manual team routes apply the current competition minimum on first submission and every revision", async t => {
  const { applicantUserId, ...input } = await fixture();
  const { encode } = await import("next-auth/jwt");
  const { POST } = await import("@/app/api/applications/route");
  const { PUT } = await import("@/app/api/applications/[id]/route");
  const origin = "http://localhost:3000";
  const headers = new Headers({ origin, "content-type": "application/json", "x-csrf-token": "synthetic" });
  const signIn = async (uid: string) => {
    const jwt = await encode({ token: { uid }, secret: process.env.AUTH_SECRET!, salt: "authjs.session-token" });
    headers.set("cookie", `authjs.session-token=${jwt}; competition_csrf_token=synthetic`);
  };
  await signIn(applicantUserId!);
  // Supply only Next's request headers. The real guard resolves the signed account and current grants.
  const { createRequire } = await import("node:module");
  t.mock.method(createRequire(import.meta.url)("next/headers"), "headers", async () => headers);
  const body = JSON.stringify({ ...input, teamMembers: [] });
  const setMinimum = (minimum: number) => query("UPDATE competition SET min_team_size=$2 WHERE id=$1", [input.competitionId, minimum]);
  await setMinimum(1);
  const response = await POST(new Request(origin + "/api/applications", { method: "POST", headers, body }));
  assert.equal(response.status, 201, await response.clone().text());
  const id = (await response.json()).application.id;
  await query("UPDATE registration SET status='rejected' WHERE registration_no=$1", [id]);
  const resubmit = () => PUT(new Request(origin + "/api/applications/" + id, { method: "PUT", headers, body }),
    { params: Promise.resolve({ id }) });
  const other = await fixture();
  await signIn(other.applicantUserId!);
  assert.equal((await resubmit()).status, 404);
  await assert.rejects(updateApplicationService(id, input, { id: other.applicantUserId }), /无权修改/);
  await signIn(applicantUserId!);
  await setMinimum(3);
  const invalid = await resubmit();
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).message, "团队报名至少填写 2 名队员信息。");
  await setMinimum(1);
  const accepted = await resubmit();
  assert.equal(accepted.status, 200, await accepted.clone().text());
  assert.deepEqual((await query("SELECT status,revision_no FROM registration WHERE registration_no=$1", [id])).rows[0],
    { status: "submitted", revision_no: 2 });
});

test("submission commits canonical profile, encrypted members, revision and audit together", async () => {
  const input = await fixture();
  const application = await submitApplicationService(input, { id: input.applicantUserId });
  assert.equal(application.status, "submitted");
  const { rows: [registration] } = await query("SELECT * FROM registration WHERE registration_no=$1", [application.id]);
  assert.equal(registration.applicant_snapshot_json.name, "账号姓名");
  assert.equal(registration.revision_no, 1);
  const members = await query("SELECT * FROM registration_team_member WHERE registration_id=$1 ORDER BY sort_order", [registration.id]);
  assert.deepEqual(members.rows.map((row) => row.member_role), ["leader", "member", "advisor"]);
  assert.notEqual(members.rows[1].email, input.teamMembers![0].email);
  assert.ok(members.rows[1].email_ciphertext);
  for (const table of ["registration_revision", "registration_audit_log"]) {
    assert.equal((await query(`SELECT count(*)::int AS count FROM ${table} WHERE registration_id=$1`, [registration.id])).rows[0].count, 1);
  }
  const owner = await getApplicationDetailForUser({ applicationId: application.id, userId: input.applicantUserId!, email: input.email });
  assert.equal(owner?.readOnly, false);
  const member = await getApplicationDetailForUser({ applicationId: application.id, userId: randomUUID(), email: input.teamMembers![0].email });
  assert.equal(member?.readOnly, true);
  assert.equal(await getApplicationDetailForUser({ applicationId: application.id, userId: randomUUID(), email: "other@example.invalid" }), undefined);
});

for (const table of ["registration_team_member", "registration_revision", "registration_audit_log"]) {
  test(`failure in ${table} rolls back registration, form and all snapshots`, async () => {
    const input = await fixture();
    await query(`CREATE FUNCTION fail_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected regression failure'; END $$`);
    await query(`CREATE TRIGGER regression_failure BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION fail_insert()`);
    try {
      await assert.rejects(submitApplicationService(input, { id: input.applicantUserId }));
      assert.equal((await query("SELECT count(*)::int AS count FROM registration WHERE competition_id=$1", [input.competitionId])).rows[0].count, 0);
      assert.equal((await query("SELECT count(*)::int AS count FROM registration_form WHERE competition_id=$1", [input.competitionId])).rows[0].count, 0);
    } finally {
      await query(`DROP TRIGGER regression_failure ON ${table}`);
      await query("DROP FUNCTION fail_insert()");
    }
  });
}

test("same-track concurrent submissions have one winner; a different track remains available", async () => {
  const input = await fixture();
  // Initialize the form to isolate the registration uniqueness constraint from form creation races.
  await submitApplicationService({ ...input, selectedSubTrack: "B" }, { id: input.applicantUserId });
  const results = await Promise.allSettled([submitApplicationService(input, { id: input.applicantUserId }), submitApplicationService(input, { id: input.applicantUserId })]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal((await query("SELECT count(*)::int AS count FROM registration WHERE competition_id=$1", [input.competitionId])).rows[0].count, 2);
});

test("identity mismatch and closed window perform no registration write", async () => {
  const input = await fixture();
  await assert.rejects(submitApplicationService({ ...input, email: "forged@example.invalid" }, { id: input.applicantUserId }), /报名邮箱/);
  await query("UPDATE competition SET registration_end_at=now()-interval '1 minute' WHERE id=$1", [input.competitionId]);
  await assert.rejects(submitApplicationService(input, { id: input.applicantUserId }), /报名已截止/);
  assert.equal((await query("SELECT count(*)::int AS count FROM registration WHERE competition_id=$1", [input.competitionId])).rows[0].count, 0);
});

test("persisted assignments resolve only active matching role scopes", async () => {
  const input = await fixture();
  await query(`INSERT INTO role_assignment (user_id,role,scope_type,competition_id,club_slug,expires_at,revoked_at) VALUES
    ($1,'competition_admin','competition',$2,null,null,null),
    ($1,'club_admin','club',null,$3,null,null),
    ($1,'temporary_admin','global',null,null,now()-interval '1 minute',null),
    ($1,'business_admin','global',null,null,null,now()),
    ($1,'super_admin','club',null,'wrong-scope',null,null)`, [input.applicantUserId, input.competitionId, clubsData[0].id]);
  const current = await resolveCurrentSessionUser(input.applicantUserId!);
  assert.equal(current?.role, "competition_admin");
  assert.deepEqual(current?.scopedCompetitionIds, [input.competitionId]);
  assert.deepEqual(current?.scopedClubSlugs, [clubsData[0].id]);
  assert.equal(current?.roles.includes("super_admin"), false);
  assert.equal(current?.roles.includes("temporary_admin"), false);
  assert.equal(current?.roles.includes("business_admin"), false);
  await query("UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1", [input.applicantUserId]);
  const revoked = await resolveCurrentSessionUser(input.applicantUserId!);
  assert.deepEqual(revoked?.roles, ["student_user"]);
  assert.deepEqual(revoked?.scopedClubSlugs, []);
  await query('UPDATE "user" SET status=\'disabled\' WHERE id=$1', [input.applicantUserId]);
  assert.equal(await resolveCurrentSessionUser(input.applicantUserId!), undefined);
});

test("old signed JWT loses revoked roles and disabled identity through the actual Auth.js handler", async () => {
  const input = await fixture();
  await query("INSERT INTO role_assignment (user_id,role,scope_type,club_slug) VALUES ($1,'club_admin','club',$2)", [input.applicantUserId, clubsData[0].id]);
  const { encode } = await import("next-auth/jwt");
  const { NextRequest } = await import("next/server");
  const { handlers } = await import("@/lib/auth/auth");
  const jwt = await encode({ token: { uid: input.applicantUserId, role: "super_admin", roles: ["super_admin"], scopedClubSlugs: ["math"] },
    secret: process.env.AUTH_SECRET!, salt: "authjs.session-token" });
  async function readOldSession() {
    const response = await handlers.GET(new NextRequest("http://localhost:3000/api/auth/session", { headers: { cookie: `authjs.session-token=${jwt}` } }));
    assert.equal(response.status, 200);
    return response.json();
  }
  const active = await readOldSession();
  assert.equal(active.user.role, "student_user");
  assert.deepEqual(active.user.scopedClubSlugs, [clubsData[0].id]);
  await query("UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1", [input.applicantUserId]);
  assert.deepEqual((await readOldSession()).user.scopedClubSlugs, []);
  await query('UPDATE "user" SET status=\'disabled\' WHERE id=$1', [input.applicantUserId]);
  assert.equal(await readOldSession(), null);
});

test("resource download requires a referenced key and owner or competition read scope", async () => {
  const input = await fixture();
  const application = await submitApplicationService(input, { id: input.applicantUserId });
  const key = `uploads/private/registration/${input.competitionId}/document.pdf`;
  await query("UPDATE registration SET payload_json=payload_json || $1::jsonb WHERE registration_no=$2", [JSON.stringify({ attachments: [{ storageKey: key }] }), application.id]);
  const actor = async (role: SessionUser["role"], scopes: string[] = []): Promise<SessionUser> => {
    const id = randomUUID();
    await query('INSERT INTO "user"(id,name,email) VALUES ($1,$2,$3)', [id, "测试访问者", `${id}@example.invalid`]);
    if (role === "competition_admin") {
      for (const competitionId of scopes) await query("INSERT INTO role_assignment(user_id,role,scope_type,competition_id) VALUES ($1,$2,'competition',$3)", [id, role, competitionId]);
    } else await query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES ($1,$2,'global')", [id, role]);
    return { id, name: "测试访问者", role, roles: [role], scopedCompetitionIds: scopes, scopedClubSlugs: [], source: "authjs" };
  };
  const owner = await resolveCurrentSessionUser(input.applicantUserId!);
  assert.equal(await canUserDownloadRegistrationAttachment(owner!, key), true);
  const manager = await actor("competition_admin", [input.competitionId]);
  assert.equal(await canUserDownloadRegistrationAttachment(manager, key), true);
  assert.equal(await canUserDownloadRegistrationAttachment(await actor("competition_admin"), key), false);
  for (const role of ["student_user", "analytics_viewer", "security_admin", "supervisor", "content_editor", "temporary_admin"] as const) {
    assert.equal(await canUserDownloadRegistrationAttachment(await actor(role), key), false);
  }
  assert.equal(await canUserDownloadRegistrationAttachment(await actor("business_admin"), key.replace("document.pdf", "unreferenced.pdf")), false);
  await query("UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1", [manager.id]);
  assert.equal(await canUserDownloadRegistrationAttachment(manager, key), false);
  await query('UPDATE "user" SET status=\'disabled\' WHERE id=$1', [input.applicantUserId]);
  assert.equal(await canUserDownloadRegistrationAttachment(owner!, key), false);
});

test("service identity comes from the session argument even when the payload contains another ID", async () => {
  const input = await fixture();
  const application = await submitApplicationService({ ...input, applicantUserId: randomUUID() } as SubmitApplicationInput,
    { id: input.applicantUserId });
  assert.equal((await query("SELECT applicant_user_id FROM registration WHERE registration_no=$1", [application.id])).rows[0].applicant_user_id, input.applicantUserId);
  await assert.rejects(submitApplicationService(input, {}), /登录会话已失效/);
});



function reviewInput(input: SubmitApplicationInput, id: string, action: "approve" | "reject" | "cancel" | "withdraw") {
  return { id, competitionId: input.competitionId, action, comment: "合成审核原因",
    operator: { userId: input.applicantUserId, name: "审核者", role: "super_admin" },
    // A legacy caller may still send this stale hint; the domain must read current state.
    currentStatus: "submitted" } as Parameters<typeof reviewApplicationService>[0];
}

test("stale caller status cannot reject an already approved registration", async () => {
  const input = await fixture();
  const application = await submitApplicationService(input, { id: input.applicantUserId });
  await reviewApplicationService(reviewInput(input, application.id, "approve"));
  await assert.rejects(reviewApplicationService(reviewInput(input, application.id, "reject")), /非法状态流转/);
  assert.equal((await query("SELECT status FROM registration WHERE registration_no=$1", [application.id])).rows[0].status, "approved");
});

test("advisor count obeys the actual competition configuration before any write", async () => {
  const input = await fixture();
  input.advisors = Array.from({ length: 3 }, (_, index) => ({ ...input.advisors![0], name: "老师" + index }));
  await assert.rejects(submitApplicationService(input, { id: input.applicantUserId }), /指导老师.*超过.*2/);
  assert.equal((await query("SELECT count(*)::int AS count FROM registration WHERE competition_id=$1", [input.competitionId])).rows[0].count, 0);
  assert.equal((await query("SELECT count(*)::int AS count FROM registration_form WHERE competition_id=$1", [input.competitionId])).rows[0].count, 0);
});

async function waitForDatabaseLock(pattern: string, event: string) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const found = await query("SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid() AND wait_event_type='Lock' AND query ILIKE $2 AND wait_event=$3", [databaseName, pattern, event]);
    if (found.rows[0].count > 0) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error("Expected blocked transaction did not arrive: " + pattern);
}

test("withdrawal owns the row lock and a queued review observes withdrawn state", async () => {
  const input = await fixture();
  const application = await submitApplicationService(input, { id: input.applicantUserId });
  const blocker = await testPool.connect();
  const operations: Promise<unknown>[] = [];
  await query("CREATE FUNCTION pause_withdrawal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='withdrawn' THEN PERFORM pg_advisory_xact_lock(77112001); END IF; RETURN NEW; END $$");
  await query("CREATE TRIGGER pause_withdrawal BEFORE UPDATE ON registration FOR EACH ROW EXECUTE FUNCTION pause_withdrawal()");
  try {
    await blocker.query("SELECT pg_advisory_lock(77112001)");
    const withdrawal = withdrawApplicationService(application.id, undefined, { id: input.applicantUserId });
    operations.push(withdrawal);
    await waitForDatabaseLock('%registration%', 'advisory');
    const review = reviewApplicationService(reviewInput(input, application.id, 'approve')).then(
      value => ({ value, error: null }), error => ({ value: null, error }));
    operations.push(review);
    await waitForDatabaseLock('%registration%for update%', 'transactionid');
    await blocker.query("SELECT pg_advisory_unlock(77112001)");
    await withdrawal;
    assert.match(String((await review).error), /非法状态流转/);
    assert.equal((await query("SELECT status FROM registration WHERE registration_no=$1", [application.id])).rows[0].status, 'withdrawn');
    const audits = await query("SELECT from_status,to_status FROM registration_audit_log WHERE registration_id=(SELECT id FROM registration WHERE registration_no=$1) ORDER BY created_at", [application.id]);
    assert.deepEqual(audits.rows.at(-1), { from_status: 'submitted', to_status: 'withdrawn' });
    assert.equal(audits.rows.length, 2);
  } finally {
    await blocker.query("SELECT pg_advisory_unlock(77112001)");
    await Promise.allSettled(operations);
    await query("DROP TRIGGER pause_withdrawal ON registration");
    await query("DROP FUNCTION pause_withdrawal()");
    blocker.release();
  }
});

test("two concurrent resubmissions produce one revision and a complete winning snapshot", async () => {
  const input = await fixture();
  const application = await submitApplicationService(input, { id: input.applicantUserId });
  await reviewApplicationService(reviewInput(input, application.id, 'reject'));
  const results = await Promise.allSettled(['first','second'].map(statement =>
    updateApplicationService(application.id, { ...input, statement }, { id: input.applicantUserId })));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const registration = (await query("SELECT id,status,revision_no,payload_json FROM registration WHERE registration_no=$1", [application.id])).rows[0];
  assert.equal(registration.status, 'submitted');
  assert.equal(registration.revision_no, 2);
  assert.ok(['first','second'].includes(registration.payload_json.statement));
  const revision = (await query("SELECT payload_snapshot_json FROM registration_revision WHERE registration_id=$1 AND revision_no=2", [registration.id])).rows[0];
  assert.deepEqual(revision.payload_snapshot_json, registration.payload_json);
  assert.equal((await query("SELECT count(*)::int AS count FROM registration_team_member WHERE registration_id=$1", [registration.id])).rows[0].count, 3);
  assert.equal((await query("SELECT count(*)::int AS count FROM registration_audit_log WHERE registration_id=$1 AND action='resubmit'", [registration.id])).rows[0].count, 1);
});

test("first submissions on different tracks share one form and version without a creation race", async () => {
  const input = await fixture();
  const results = await Promise.allSettled(['A','B'].map(selectedSubTrack => submitApplicationService({ ...input, selectedSubTrack }, { id: input.applicantUserId })));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 2);
  assert.equal((await query("SELECT count(*)::int AS count FROM registration_form WHERE competition_id=$1", [input.competitionId])).rows[0].count, 1);
  assert.equal((await query("SELECT count(*)::int AS count FROM registration_form_version WHERE form_id=(SELECT id FROM registration_form WHERE competition_id=$1)", [input.competitionId])).rows[0].count, 1);
});

for (const table of ['registration_team_member','registration_revision','registration_audit_log']) {
  test('resubmission failure in ' + table + ' restores previous members, snapshot and revision', async () => {
    const input = await fixture();
    const application = await submitApplicationService(input, { id: input.applicantUserId });
    await reviewApplicationService(reviewInput(input, application.id, 'reject'));
    const before = (await query('SELECT * FROM registration WHERE registration_no=$1', [application.id])).rows[0];
    const members = (await query('SELECT * FROM registration_team_member WHERE registration_id=$1 ORDER BY sort_order', [before.id])).rows;
    await query("CREATE FUNCTION fail_resubmission() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected resubmission failure'; END $$");
    await query('CREATE TRIGGER fail_resubmission BEFORE INSERT ON ' + table + ' FOR EACH ROW EXECUTE FUNCTION fail_resubmission()');
    try {
      await assert.rejects(updateApplicationService(application.id, { ...input, statement: 'new snapshot' }, { id: input.applicantUserId }));
      assert.deepEqual((await query('SELECT * FROM registration WHERE id=$1', [before.id])).rows[0], before);
      assert.deepEqual((await query('SELECT * FROM registration_team_member WHERE registration_id=$1 ORDER BY sort_order', [before.id])).rows, members);
      assert.equal((await query('SELECT count(*)::int AS count FROM registration_revision WHERE registration_id=$1', [before.id])).rows[0].count, 1);
      assert.equal((await query('SELECT count(*)::int AS count FROM registration_audit_log WHERE registration_id=$1', [before.id])).rows[0].count, 2);
    } finally {
      await query('DROP TRIGGER fail_resubmission ON ' + table);
      await query('DROP FUNCTION fail_resubmission()');
    }
  });
}

test("bulk review retains per-record savepoints when another record is withdrawn after preflight", async () => {
  let firstInput = await fixture();
  let secondInput = await fixture();
  if (firstInput.competitionId > secondInput.competitionId) [firstInput, secondInput] = [secondInput, firstInput];
  const first = await submitApplicationService(firstInput, { id: firstInput.applicantUserId });
  const second = await submitApplicationService(secondInput, { id: secondInput.applicantUserId });
  const blocker = await testPool.connect();
  let operation: Promise<unknown> | undefined;
  await query("CREATE FUNCTION pause_bulk_review() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.registration_no='" + first.id + "' AND NEW.status='approved' THEN PERFORM pg_advisory_xact_lock(77112002); END IF; RETURN NEW; END $$");
  await query("CREATE TRIGGER pause_bulk_review BEFORE UPDATE ON registration FOR EACH ROW EXECUTE FUNCTION pause_bulk_review()");
  try {
    await blocker.query('SELECT pg_advisory_lock(77112002)');
    const bulk = bulkReviewApplicationsService({ ids: [first.id,second.id], action: 'approve', comment: '批量审核', operator: reviewInput(firstInput, first.id, 'approve').operator });
    operation = bulk;
    await waitForDatabaseLock('%registration%', 'advisory');
    await withdrawApplicationService(second.id, undefined, { id: secondInput.applicantUserId });
    await blocker.query('SELECT pg_advisory_unlock(77112002)');
    assert.deepEqual(await bulk, { updated: 1 });
    assert.equal((await query('SELECT status FROM registration WHERE registration_no=$1', [second.id])).rows[0].status, 'withdrawn');
  } finally {
    await blocker.query('SELECT pg_advisory_unlock(77112002)');
    if (operation) await Promise.allSettled([operation]);
    await query('DROP TRIGGER pause_bulk_review ON registration');
    await query('DROP FUNCTION pause_bulk_review()');
    blocker.release();
  }
});

test("competition save rejects an illegal status without changing fields, form or rich-text reference", async () => {
  const input = await fixture();
  await submitApplicationService(input, { id: input.applicantUserId });
  const content = await storeRichTextContent({ entityType: 'competition', entityId: input.competitionId, fieldName: 'description', html: '<p>Original content</p>' });
  await query('UPDATE competition SET description=$1,description_storage_key=$2 WHERE id=$3', [content.plainText,content.storageKey,input.competitionId]);
  const before = (await query('SELECT * FROM competition WHERE id=$1', [input.competitionId])).rows[0];
  const form = (await query('SELECT * FROM registration_form WHERE competition_id=$1', [input.competitionId])).rows[0];
  await assert.rejects(updateCompetitionService({ competitionId: input.competitionId, changes: { title: '新标题', description: '<p>New content</p>', maxAdvisors: 4, faqs: [{ question: 'new',answer: 'answer' }] }, toStatus: 'upcoming', reason: 'invalid transition', operator: reviewInput(input, '', 'approve').operator }), /非法比赛状态流转/);
  assert.deepEqual((await query('SELECT * FROM competition WHERE id=$1', [input.competitionId])).rows[0], before);
  assert.deepEqual((await query('SELECT * FROM registration_form WHERE competition_id=$1', [input.competitionId])).rows[0], form);
  assert.equal((await query('SELECT count(*)::int AS count FROM competition_faq WHERE competition_id=$1', [input.competitionId])).rows[0].count, 0);
  assert.equal(await resolveRichTextContent({ entityType: "competition", entityId: input.competitionId, storageKey: content.storageKey }), '<p>Original content</p>');
});

test("archive audit failure rolls back competition save and cancellation of all registrations", async () => {
  const input = await fixture();
  const application = await submitApplicationService(input, { id: input.applicantUserId });
  const before = (await query('SELECT * FROM competition WHERE id=$1', [input.competitionId])).rows[0];
  const form = (await query('SELECT * FROM registration_form WHERE competition_id=$1', [input.competitionId])).rows[0];
  await query("CREATE FUNCTION fail_archive_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='system_cancel' THEN RAISE EXCEPTION 'injected archive failure'; END IF; RETURN NEW; END $$");
  await query('CREATE TRIGGER fail_archive_audit BEFORE INSERT ON registration_audit_log FOR EACH ROW EXECUTE FUNCTION fail_archive_audit()');
  try {
    await assert.rejects(updateCompetitionService({ competitionId: input.competitionId, changes: { title: '归档保存', maxTeamSize: 4, maxAdvisors: 3, faqs: [{ question: 'q',answer: 'a' }], attachments: ['test.pdf'] }, toStatus: 'archived', reason: '测试取消', operator: reviewInput(input, '', 'approve').operator }));
    assert.deepEqual((await query('SELECT * FROM competition WHERE id=$1', [input.competitionId])).rows[0], before);
    assert.deepEqual((await query('SELECT * FROM registration_form WHERE competition_id=$1', [input.competitionId])).rows[0], form);
    assert.equal((await query('SELECT status FROM registration WHERE registration_no=$1', [application.id])).rows[0].status, 'submitted');
    for (const table of ['competition_status_log','competition_faq','competition_attachment']) {
      assert.equal((await query('SELECT count(*)::int AS count FROM ' + table + ' WHERE competition_id=$1', [input.competitionId])).rows[0].count, 0);
    }
  } finally {
    await query('DROP TRIGGER fail_archive_audit ON registration_audit_log');
    await query('DROP FUNCTION fail_archive_audit()');
  }
});

test("an archive holds the competition lock and a queued submission observes archived state", async () => {
  const input = await fixture();
  const existing = await submitApplicationService(input, { id: input.applicantUserId });
  const blocker = await testPool.connect();
  const operations: Promise<unknown>[] = [];
  await query("CREATE FUNCTION pause_archive() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(77112003); RETURN NEW; END $$");
  await query('CREATE TRIGGER pause_archive BEFORE INSERT ON competition_status_log FOR EACH ROW EXECUTE FUNCTION pause_archive()');
  try {
    await blocker.query('SELECT pg_advisory_lock(77112003)');
    const archive = changeCompetitionStatusService({ competitionId: input.competitionId, toStatus: 'archived', reason: '测试终止', operator: reviewInput(input, '', 'approve').operator });
    operations.push(archive);
    await waitForDatabaseLock('%competition_status_log%', 'advisory');
    const submission = submitApplicationService({ ...input, selectedSubTrack: 'B' }, { id: input.applicantUserId }).then(value => ({ value,error: null }), error => ({ value: null,error }));
    operations.push(submission);
    await waitForDatabaseLock('%competition%for share%', 'transactionid');
    await blocker.query('SELECT pg_advisory_unlock(77112003)');
    await archive;
    assert.match(String((await submission).error), /不在报名阶段/);
    assert.equal((await query('SELECT status FROM registration WHERE registration_no=$1', [existing.id])).rows[0].status, 'cancelled');
    assert.equal((await query('SELECT count(*)::int AS count FROM registration WHERE competition_id=$1', [input.competitionId])).rows[0].count, 1);
  } finally {
    await blocker.query('SELECT pg_advisory_unlock(77112003)');
    await Promise.allSettled(operations);
    await query('DROP TRIGGER pause_archive ON competition_status_log');
    await query('DROP FUNCTION pause_archive()');
    blocker.release();
  }
});


test("review resolves actual scope and failed audit preserves the original status", async () => {
  const input = await fixture();
  const app = await submitApplicationService(input, { id: input.applicantUserId });
  const command = reviewInput(input, app.id, 'approve');
  await assert.rejects(reviewApplicationService({ ...command, competitionId: randomUUID() }), /不属于/);
  await assert.rejects(reviewApplicationService({ ...command, operator: { ...command.operator, role: 'competition_admin', roles: ['competition_admin'], scopedCompetitionIds: [randomUUID()] } }), /作用域|权限|授权/);
  await query("CREATE FUNCTION fail_review_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='approve' THEN RAISE EXCEPTION 'injected review failure'; END IF; RETURN NEW; END $$");
  await query('CREATE TRIGGER fail_review_audit BEFORE INSERT ON registration_audit_log FOR EACH ROW EXECUTE FUNCTION fail_review_audit()');
  try {
    await assert.rejects(reviewApplicationService(command));
    const row = (await query('SELECT status, approved_at, last_reviewed_at FROM registration WHERE registration_no=$1', [app.id])).rows[0];
    assert.deepEqual(row, { status: 'submitted', approved_at: null, last_reviewed_at: null });
    assert.equal((await query('SELECT count(*)::int AS count FROM registration_audit_log WHERE registration_id=(SELECT id FROM registration WHERE registration_no=$1)', [app.id])).rows[0].count, 1);
  } finally {
    await query('DROP TRIGGER fail_review_audit ON registration_audit_log');
    await query('DROP FUNCTION fail_review_audit()');
  }
});


const contentAdmin = { role: "super_admin" as const };
function competitionContentInput(slug: string) {
  return { slug, title: "内容创建回归", category: "数学", competitionYear: 2026, recognition: "unlisted" as const,
    summary: "摘要", department: "学院", registrationMode: "individual" as const, maxTeamSize: 1,
    description: "<p>创建正文</p>", faqs: [{ question: "Q", answer: "A" }] };
}

test("object write failure leaves no partial competition or notice and preserves old notice", async () => {
  const input = await fixture();
  const old = await createNoticeService({ competitionId: input.competitionId, title: "旧通知", content: "<p>旧正文</p>", status: "draft" }, contentAdmin);
  const before = (await query('SELECT * FROM competition_notice WHERE id=$1', [old!.id])).rows[0];
  const blocked = path.join(storageRoot!, "not-a-directory");
  await writeFile(blocked, "storage failure fixture");
  process.env.UPLOAD_LOCAL_DIR = blocked;
  try {
    await assert.rejects(createCompetitionService(competitionContentInput("storage-failure"), contentAdmin));
    await assert.rejects(createNoticeService({ competitionId: input.competitionId, title: "失败通知", content: "<p>失败</p>", status: "draft" }, contentAdmin));
    await assert.rejects(updateNoticeService(old!.id, { content: "<p>失败更新</p>" }, contentAdmin));
    assert.equal((await query("SELECT count(*)::int AS n FROM competition WHERE slug='storage-failure'")).rows[0].n, 0);
    assert.equal((await query("SELECT count(*)::int AS n FROM competition_notice WHERE title='失败通知'")).rows[0].n, 0);
    assert.deepEqual((await query('SELECT * FROM competition_notice WHERE id=$1', [old!.id])).rows[0], before);
  } finally { process.env.UPLOAD_LOCAL_DIR = storageRoot; }
  assert.equal((await getNoticeById(old!.id))?.content, "<p>旧正文</p>");
});

test("competition creation rolls back its row and children if a later SQL insert fails", async t => {
  const log = t.mock.method(console, "error", () => undefined);
  await query("CREATE FUNCTION fail_content_create() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected content SQL failure'; END $$");
  await query("CREATE TRIGGER content_failure BEFORE INSERT ON competition_faq FOR EACH ROW EXECUTE FUNCTION fail_content_create()");
  try {
    await assert.rejects(createCompetitionService(competitionContentInput("db-failure"), contentAdmin));
    assert.equal((await query("SELECT count(*)::int AS n FROM competition WHERE slug='db-failure'")).rows[0].n, 0);
    assert.ok(log.mock.calls.some(call => call.arguments[0] === "[rich-text] uncommitted object"));
  } finally { await query("DROP TRIGGER content_failure ON competition_faq"); await query("DROP FUNCTION fail_content_create()"); }
  const created = await createCompetitionService(competitionContentInput("content-success"), contentAdmin);
  assert.equal(created.description, "<p>创建正文</p>"); assert.equal(created.faqs.length, 1);
});

test("notice SQL failure preserves old reference and logs only the new orphan key", async t => {
  const input = await fixture();
  const old = await createNoticeService({ competitionId: input.competitionId, title: "通知原文", content: "<p>旧</p>", status: "draft" }, contentAdmin);
  const before = (await query('SELECT * FROM competition_notice WHERE id=$1', [old!.id])).rows[0];
  const log = t.mock.method(console, "error", () => undefined);
  await query("CREATE FUNCTION fail_notice_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected notice SQL failure'; END $$");
  await query("CREATE TRIGGER notice_failure BEFORE UPDATE ON competition_notice FOR EACH ROW EXECUTE FUNCTION fail_notice_update()");
  try {
    await assert.rejects(updateNoticeService(old!.id, { title: "不能提交", content: "<p>新</p>" }, contentAdmin));
    assert.deepEqual((await query('SELECT * FROM competition_notice WHERE id=$1', [old!.id])).rows[0], before);
    assert.ok(log.mock.calls.some(call => call.arguments[0] === "[rich-text] uncommitted object"));
  } finally { await query("DROP TRIGGER notice_failure ON competition_notice"); await query("DROP FUNCTION fail_notice_update()"); }
  assert.equal((await getNoticeById(old!.id))?.content, "<p>旧</p>");
  const updated = await updateNoticeService(old!.id, { content: '<p>新<script>bad()</script></p>' }, contentAdmin);
  assert.equal(updated?.content, "<p>新</p>");
});

test("notice source and target scope and explicit global null are checked before storage writes", async () => {
  const a = await fixture(), b = await fixture();
  const old = await createNoticeService({ competitionId: a.competitionId, title: "作用域通知", content: "<p>原文</p>", status: "draft" }, contentAdmin);
  const before = await readdir(storageRoot!, { recursive: true });
  const actor = { role: "competition_admin" as const, scopedCompetitionIds: [b.competitionId] };
  for (const changes of [{ competitionId: b.competitionId, content: "<p>盗取</p>" }, { competitionId: null }]) {
    await assert.rejects(updateNoticeService(old!.id, changes, actor), e => e instanceof NoticeMutationError && e.status === 403);
  }
  await assert.rejects(updateNoticeService(old!.id, { competitionId: null }, { ...actor, scopedCompetitionIds: [a.competitionId] }), e => e instanceof NoticeMutationError && e.status === 403);
  await assert.rejects(deleteNoticeService(old!.id, actor), e => e instanceof NoticeMutationError && e.status === 403);
  await assert.rejects(createCompetitionService(competitionContentInput("denied"), { role: "student_user" }));
  assert.deepEqual(await readdir(storageRoot!, { recursive: true }), before);
  assert.equal((await updateNoticeService(old!.id, { competitionId: null }, contentAdmin))?.competitionId, null);
});

test("notice SQL rejects a stale version after another transaction moves its scope", async () => {
  const a = await fixture(), b = await fixture();
  const old = await createNoticeService({ competitionId: a.competitionId, title: "竞争通知", content: "<p>原文</p>", status: "draft" }, contentAdmin);
  const snapshot = await getNoticeWriteState(old!.id);
  await query("UPDATE competition_notice SET competition_id=$1 WHERE id=$2", [b.competitionId, old!.id]);
  assert.equal(await updateNoticeRecord(old!.id, snapshot!.version, { title: "旧权限不能覆盖" }), false);
  assert.equal((await getNoticeById(old!.id))?.title, "竞争通知");
});

test("rich-text references enforce entity identity and preserve legacy keys and fallback", async () => {
  const id = randomUUID();
  const stored = await storeRichTextContent({ entityType: "club_content", entityId: id, fieldName: "content", html: "<p>所属社团正文</p>" });
  await assert.rejects(resolveRichTextContent({ entityType: "club_content", entityId: randomUUID(), storageKey: stored.storageKey }), /does not belong/);
  await assert.rejects(resolveRichTextContent({ entityType: "notice", entityId: id, storageKey: stored.storageKey }), /does not belong/);
  const legacyDir = path.join(storageRoot!, "rich_text", "club_content-" + id);
  await mkdir(legacyDir, { recursive: true }); await writeFile(path.join(legacyDir, "legacy.html"), "<p>历史<script>bad()</script></p>");
  assert.equal(await resolveRichTextContent({ entityType: "club_content", entityId: id, storageKey: "uploads/rich_text/club_content-" + id + "/legacy.html" }), "<p>历史</p>");
  assert.equal(await resolveRichTextContent({ entityType: "notice", entityId: id, fallbackPlainText: "a & b" }), "<p>a &amp; b</p>");
});

test("an unavailable formal database relation cannot silently return demo competitions", async () => {
  await query("ALTER TABLE competition RENAME TO content_test_unavailable");
  try { await assert.rejects(listCompetitions()); }
  finally { await query("ALTER TABLE content_test_unavailable RENAME TO competition"); }
});

test("a queued notice service rejects a concurrent scope move after its initial authorization", async t => {
  const a = await fixture(), b = await fixture();
  const old = await createNoticeService({ competitionId: a.competitionId, title: "并发归属通知", content: "<p>原文</p>", status: "draft" }, contentAdmin);
  const blocker = await testPool.connect();
  t.mock.method(console, "error", () => undefined);
  let operation: Promise<unknown> | undefined;
  try {
    await blocker.query("BEGIN");
    await blocker.query("UPDATE competition_notice SET competition_id=$1 WHERE id=$2", [b.competitionId, old!.id]);
    operation = updateNoticeService(old!.id, { content: "<p>过时内容</p>" }, {
      role: "competition_admin", scopedCompetitionIds: [a.competitionId],
    }).then(() => null, error => error);
    await waitForDatabaseLock('%update "competition_notice"%', 'transactionid');
    await blocker.query("COMMIT");
    const error = await operation;
    assert.ok(error instanceof NoticeMutationError && error.status === 409);
    assert.equal((await getNoticeById(old!.id))?.content, "<p>原文</p>");
  } finally { await blocker.query("ROLLBACK"); await operation; blocker.release(); }
});


async function editableContentFixture() {
  const input = await fixture();
  await query("INSERT INTO role_assignment(user_id,role,scope_type,club_slug) VALUES ($1,'club_admin','club',$2)", [input.applicantUserId!, clubsData[0].id]);
  const actor = { userId: input.applicantUserId!, role: "club_admin" as const, roles: ["club_admin" as const], scopedClubSlugs: [clubsData[0].id] };
  const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer();
  const stored = await saveUploadedFile({ scope: "club", competitionId: clubsData[0].id, file: new File([new Uint8Array(image)], "cover.png", { type: "image/png" }) });
  const clubInput = { clubSlug: clubsData[0].id, contentType: "announcement" as const, title: "社团原文", content: "<p>原文</p>", coverImage: stored.publicUrl };
  const club = await createClubContent(actor, clubInput);
  const post = await createExperiencePost(actor.userId, { title: "经验原文", content: "<p>原文</p>" }, contentAdmin);
  assert.ok(club); assert.ok(post);
  return { actor, clubInput, club, post };
}

test("club cover validation rejects missing, empty, foreign and unavailable assets before writes", async () => {
  const { actor, clubInput, club } = await editableContentFixture();
  const before = await readdir(storageRoot!, { recursive: true });
  for (const coverImage of [undefined, null, "", "https://example.invalid/image.png", "/api/uploads?key=uploads/club/foreign/public/no.png", "/api/uploads?key=uploads/club/" + club.clubSlug + "/public/missing.png"]) {
    await assert.rejects(createClubContent(actor, { ...clubInput, coverImage }));
  }
  for (const coverImage of [null, "", "https://example.invalid/image.png"]) {
    await assert.rejects(updateClubContent(club.id, actor, club.clubSlug, { expectedRevision: club.revision, coverImage }));
  }
  assert.deepEqual(await readdir(storageRoot!, { recursive: true }), before);
  const updated = await updateClubContent(club.id, actor, club.clubSlug, { expectedRevision: club.revision, title: "保留封面" });
  assert.equal(updated.coverImage, club.coverImage);
  const corrupt = await saveUploadedFile({ scope: "club", competitionId: club.clubSlug, file: new File(["broken"], "broken.png", { type: "image/png" }) });
  await assert.rejects(validateClubImage(corrupt.publicUrl, club.clubSlug), /图片格式或内容无效/);
});

test("club direct publish, edit, offline and retry share a revision without changing visibility", async () => {
  const { actor, club } = await editableContentFixture();
  const publish = () => executeClubContentAction(club.id, actor, club.clubSlug, "publish", { expectedRevision: 1 });
  await publish(); await publish();
  assert.equal((await query("SELECT count(*)::int AS n FROM club_content_logs WHERE content_id=$1 AND action='publish'", [club.id])).rows[0].n, 1);
  const published = (await getClubContentById(club.id))!;
  assert.equal(published.status, "published"); assert.equal(published.revision, 2);
  await assert.rejects(updateClubContent(club.id, actor, club.clubSlug, { expectedRevision: 1, title: "过时" }), ClubStatusConflictError);
  const edited = await updateClubContent(club.id, actor, club.clubSlug, { expectedRevision: 2, title: "公开新文", content: "<p>新版</p>" });
  assert.equal(edited.status, "published"); assert.equal(edited.revision, 3); assert.deepEqual(edited.publishedAt, published.publishedAt);
  await assert.rejects(publish(), ClubStatusConflictError);
  await executeClubContentAction(club.id, actor, club.clubSlug, "offline", { expectedRevision: 3 });
  const offline = await updateClubContent(club.id, actor, club.clubSlug, { expectedRevision: 4, title: "离线修改" });
  assert.equal(offline.status, "offline"); assert.equal(offline.revision, 5);
  await assert.rejects(executeClubContentAction(club.id, actor, clubsData[1].id, "publish", { expectedRevision: 5 }), ClubForbiddenError);
  await executeClubContentAction(club.id, actor, club.clubSlug, "delete", { expectedRevision: 5 });
  assert.equal(await getClubContentById(club.id), null);
});

test("club concurrent saves cannot overwrite the same published revision", async () => {
  const { actor, club } = await editableContentFixture();
  await executeClubContentAction(club.id, actor, club.clubSlug, "publish", { expectedRevision: 1 });
  const results = await Promise.allSettled(["版本甲", "版本乙"].map(title => updateClubContent(club.id, actor, club.clubSlug, { expectedRevision: 2, title })));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  const failure = results.find(r => r.status === "rejected");
  assert.ok(failure?.status === "rejected" && failure.reason instanceof ClubStatusConflictError);
  assert.equal((await getClubContentById(club.id))?.revision, 3);
});

for (const action of ["create", "save", "publish"] as const) {
  test(`club ${action} response retains its own committed revision when another save finishes before the response`, async t => {
    const { actor, club, clubInput } = await editableContentFixture();
    const contentId = action === "create" ? randomUUID() : club.id;
    const committedRevision = action === "create" ? 1 : 2;
    const db = getDb();
    const transact = db.transaction.bind(db);
    let interleave = true;
    let later: Awaited<ReturnType<typeof updateClubContent>> | undefined;
    // Pause the first command after its real COMMIT, then let another real
    // transaction finish before the service can build the first response.
    t.mock.method(db, "transaction", async (work: Parameters<typeof db.transaction>[0], config: Parameters<typeof db.transaction>[1]) => {
      const result = await transact(work, config);
      if (interleave) {
        interleave = false;
        later = await updateClubContent(contentId, actor, club.clubSlug, {
          expectedRevision: committedRevision, title: "另一位编辑的新标题", content: "<p>另一位编辑的新正文</p>",
        });
      }
      return result;
    });
    const response = action === "create"
      ? await createClubContent(actor, { ...clubInput, commandId: contentId })
      : action === "save"
      ? await updateClubContent(club.id, actor, club.clubSlug, { expectedRevision: 1, title: "本次保存的标题", content: "<p>本次保存的正文</p>" })
      : await executeClubContentAction(club.id, actor, club.clubSlug, "publish", { expectedRevision: 1 });
    assert.ok(later);
    assert.equal(later.revision, committedRevision + 1);
    assert.ok(response && "revision" in response && "title" in response && "content" in response);
    assert.equal(response.revision, committedRevision);
    assert.equal(response.title, action === "save" ? "本次保存的标题" : club.title);
    assert.equal(response.content, action === "save" ? "<p>本次保存的正文</p>" : club.content);
    assert.equal((await getClubContentById(contentId))?.revision, committedRevision + 1);
    // A client holding the first command's response must conflict, rather than
    // silently overwrite the later edit with its still-local input.
    await assert.rejects(updateClubContent(contentId, actor, club.clubSlug, {
      expectedRevision: response.revision, title: "未经核对的覆盖",
    }), ClubStatusConflictError);
  });
}

test("club create replay cannot acknowledge a revision changed since the original creation", async () => {
  const { actor, clubInput } = await editableContentFixture();
  const command = { ...clubInput, commandId: randomUUID() };
  const created = await createClubContent(actor, command);
  assert.equal((await createClubContent(actor, command)).revision, 1);
  await updateClubContent(created.id, actor, created.clubSlug, { expectedRevision: 1, title: "他人已编辑" });
  await assert.rejects(createClubContent(actor, command), ClubStatusConflictError);
  assert.equal((await getClubContentById(created.id))?.title, "他人已编辑");
});

test("club commit rejects revoked grants after object preparation and preserves published bytes", async t => {
  const { actor, club } = await editableContentFixture();
  await executeClubContentAction(club.id, actor, club.clubSlug, "publish", { expectedRevision: 1 });
  const before = (await query("SELECT * FROM club_content WHERE id=$1", [club.id])).rows[0];
  const blocker = await testPool.connect();
  const log = t.mock.method(console, "error", () => undefined);
  let pending: Promise<unknown> | undefined;
  try {
    await blocker.query("BEGIN");
    await blocker.query("UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1 AND scope_type='club'", [actor.userId]);
    pending = updateClubContent(club.id, actor, club.clubSlug, { expectedRevision: 2, content: "<p>不能发布的撤权正文</p>" }).then(() => null, error => error);
    await waitForDatabaseLock('%role_assignment%', 'transactionid');
    await blocker.query("COMMIT");
    assert.ok(await pending instanceof ClubForbiddenError);
    assert.deepEqual((await query("SELECT * FROM club_content WHERE id=$1", [club.id])).rows[0], before);
    assert.equal((await getClubContentById(club.id))?.content, "<p>原文</p>");
    assert.ok(log.mock.calls.some(call => call.arguments[0] === "[rich-text] uncommitted object"));
    await assert.rejects(updateClubContent(club.id, { ...actor, roles: ["super_admin"], role: "super_admin" }, club.clubSlug, { expectedRevision: 2, title: "伪造权限" }), ClubForbiddenError);
  } finally { await blocker.query("ROLLBACK"); await pending; blocker.release(); }
});

test("club save versus offline has exactly one winner and one revision conflict", async () => {
  const { actor, club } = await editableContentFixture();
  await executeClubContentAction(club.id, actor, club.clubSlug, "publish", { expectedRevision: 1 });
  const results = await Promise.allSettled([
    updateClubContent(club.id, actor, club.clubSlug, { expectedRevision: 2, content: "<p>新公开正文</p>" }),
    executeClubContentAction(club.id, actor, club.clubSlug, "offline", { expectedRevision: 2 }),
  ]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.ok(results.some(r => r.status === "rejected" && r.reason instanceof ClubStatusConflictError));
  assert.equal((await getClubContentById(club.id))?.revision, 3);
});

test("club authorization expiring while a save waits cannot change published content", async () => {
  const { actor, club } = await editableContentFixture();
  await executeClubContentAction(club.id, actor, club.clubSlug, "publish", { expectedRevision: 1 });
  const before = (await query("SELECT * FROM club_content WHERE id=$1", [club.id])).rows[0];
  const blocker = await testPool.connect();
  let pending: Promise<unknown> | undefined;
  try {
    await query("UPDATE role_assignment SET expires_at=clock_timestamp()+interval '2 seconds' WHERE user_id=$1 AND scope_type='club'", [actor.userId]);
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM club_content WHERE id=$1 FOR UPDATE", [club.id]);
    pending = updateClubContent(club.id, actor, club.clubSlug, { expectedRevision: 2, title: "到期后不能覆盖" }).then(() => null, error => error);
    await waitForDatabaseLock('%club_content%', 'transactionid');
    await blocker.query("SELECT pg_sleep(2.1)");
    await blocker.query("COMMIT");
    assert.ok(await pending instanceof ClubForbiddenError);
    assert.deepEqual((await query("SELECT * FROM club_content WHERE id=$1", [club.id])).rows[0], before);
    assert.equal((await getClubContentById(club.id))?.content, "<p>原文</p>");
  } finally { await blocker.query("ROLLBACK"); await pending; blocker.release(); }
});

test("club body readback failure leaves the published database and old object intact", async t => {
  const config = { UPLOAD_STORAGE_DRIVER: "s3", S3_BUCKET: "synthetic-club-bucket", S3_REGION: "synthetic", S3_ACCESS_KEY_ID: "synthetic", S3_SECRET_ACCESS_KEY: "synthetic", S3_OBJECT_PREFIX: "club-fixtures" };
  const previous = Object.keys(config).map(key => process.env[key]);
  t.after(() => Object.keys(config).forEach((key, index) => { if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index]; }));
  Object.assign(process.env, config);
  const objects = new Map<string, Buffer>(); let corruptKey: string | undefined;
  let corruptNextBody = false;
  t.mock.method(S3Client.prototype, "send", async (command: unknown) => {
    if (command instanceof PutObjectCommand) {
      objects.set(command.input.Key!, Buffer.from(command.input.Body as Uint8Array));
      if (corruptNextBody && command.input.Key!.includes("/rich_text/club_content-")) corruptKey = command.input.Key!;
      return { $metadata: {} };
    }
    assert.ok(command instanceof GetObjectCommand);
    const bytes = objects.get(command.input.Key!); assert.ok(bytes);
    return { $metadata: {}, Body: Readable.from([command.input.Key === corruptKey ? Buffer.from("corrupt body") : bytes]) };
  });
  const log = t.mock.method(console, "error", () => undefined);
  const { actor, club } = await editableContentFixture();
  await executeClubContentAction(club.id, actor, club.clubSlug, "publish", { expectedRevision: 1 });
  const before = (await query("SELECT * FROM club_content WHERE id=$1", [club.id])).rows[0];
  const oldBytes = objects.get(before.content_storage_key);
  corruptNextBody = true;
  await assert.rejects(updateClubContent(club.id, actor, club.clubSlug, { expectedRevision: 2, content: "<p>不能切换的对象</p>" }), error => (error as { code: string }).code === "STORAGE_UNAVAILABLE");
  assert.deepEqual((await query("SELECT * FROM club_content WHERE id=$1", [club.id])).rows[0], before);
  assert.deepEqual(objects.get(before.content_storage_key), oldBytes);
  assert.equal((await getClubContentById(club.id))?.content, "<p>原文</p>");
  assert.ok(log.mock.calls.some(call => call.arguments[0] === "[rich-text] uncommitted object"));
  await query("DELETE FROM club_content WHERE id=$1", [club.id]);
});

test("club creation command retries return the original record and reject changed input", async () => {
  const { actor, clubInput } = await editableContentFixture();
  const command = { ...clubInput, commandId: randomUUID() };
  const created = await createClubContent(actor, command);
  assert.equal((await createClubContent(actor, command)).id, created.id);
  await assert.rejects(createClubContent(actor, { ...command, title: "另一命令" }), ClubStatusConflictError);
  assert.equal((await query("SELECT count(*)::int AS n FROM club_content_logs WHERE content_id=$1", [created.id])).rows[0].n, 1);
});

test("club workflow inventory, apply replay and rollback preserve bodies, grants and history", async () => {
  const a = await editableContentFixture(), b = await editableContentFixture();
  await query("UPDATE club_content SET status='pending_review',review_comment='历史审核',reviewed_at=now() WHERE id=$1", [a.club.id]);
  await query("UPDATE club_content SET status='rejected',review_comment='保留驳回原因',reviewed_at=now() WHERE id=$1", [b.club.id]);
  const before = (await query("SELECT id,author_id,club_slug,content,content_storage_key,cover_image,review_comment,reviewed_at FROM club_content WHERE id=ANY($1::uuid[]) ORDER BY id", [[a.club.id, b.club.id]])).rows;
  const client = await testPool.connect();
  try {
    const dry = await migrateClubWorkflow(client, { mode: "dry-run" });
    assert.equal(dry.changed.length, 0); assert.equal(dry.issues.length, 0);
    const applied = await migrateClubWorkflow(client, { mode: "apply", batchSize: 1 });
    assert.ok(applied.changed.includes(a.club.id) && applied.changed.includes(b.club.id));
    assert.equal((await getClubContentById(a.club.id))?.status, "draft");
    const again = await migrateClubWorkflow(client, { mode: "apply", batchSize: 1, runId: applied.runId });
    assert.equal(again.changed.length, 0); assert.equal(again.immutableHash, applied.immutableHash); assert.equal(again.grantHash, applied.grantHash);
    assert.deepEqual((await query("SELECT id,author_id,club_slug,content,content_storage_key,cover_image,review_comment,reviewed_at FROM club_content WHERE id=ANY($1::uuid[]) ORDER BY id", [[a.club.id, b.club.id]])).rows, before);
    // A subsequent edit blocks rollback of that row; the untouched row can be restored.
    await updateClubContent(a.club.id, a.actor, a.club.clubSlug, { expectedRevision: 2, title: "迁移后的新编辑" });
    const rollback = await migrateClubWorkflow(client, { mode: "rollback", runId: applied.runId, batchSize: 1 });
    assert.ok(rollback.conflicts.includes(a.club.id)); assert.ok(rollback.changed.includes(b.club.id));
    assert.equal((await getClubContentById(a.club.id))?.status, "draft");
    assert.equal((await getClubContentById(b.club.id))?.status, "rejected");
    assert.equal((await getClubContentById(b.club.id))?.reviewComment, "保留驳回原因");
    const rolledAgain = await migrateClubWorkflow(client, { mode: "rollback", runId: applied.runId });
    assert.equal(rolledAgain.changed.length, 0);
    // Published records with missing covers block apply and stay public for manual remediation.
    await query("UPDATE club_content SET status='published',cover_image=null WHERE id=$1", [b.club.id]);
    const blocked = await migrateClubWorkflow(client, { mode: "dry-run" });
    assert.ok(blocked.issues.some(i => i.id === b.club.id && i.reason === "COVER_REQUIRED"));
    await assert.rejects(migrateClubWorkflow(client, { mode: "apply" }), /blocked/);
    assert.equal((await getClubContentById(b.club.id))?.status, "published");
    await query("UPDATE club_content SET status='offline',cover_image=$2 WHERE id=$1", [b.club.id, b.club.coverImage]);
  } finally { client.release(); }
});

test("club and experience storage failures leave no partial rows and preserve old references", async () => {
  const { actor, clubInput, club, post } = await editableContentFixture();
  const beforeClub = (await query('SELECT * FROM club_content WHERE id=$1', [club.id])).rows[0];
  const beforePost = (await query('SELECT * FROM experience_post WHERE id=$1', [post.id])).rows[0];
  const blocked = path.join(storageRoot!, "blocked-content-storage");
  await writeFile(blocked, "storage failure fixture");
  process.env.UPLOAD_LOCAL_DIR = blocked;
  try {
    await assert.rejects(createClubContent(actor, { ...clubInput, title: "失败社团创建" }));
    await assert.rejects(createExperiencePost(actor.userId, { title: "失败经验创建", content: "<p>不能写</p>" }, contentAdmin));
    await assert.rejects(updateClubContent(club.id, actor, club.clubSlug, { expectedRevision: club.revision, content: "<p>不能写</p>" }));
    await assert.rejects(updateExperiencePost(actor.userId, post.id, { content: "<p>不能写</p>" }));
    assert.equal((await query("SELECT count(*)::int AS n FROM club_content WHERE title='失败社团创建'")).rows[0].n, 0);
    assert.equal((await query("SELECT count(*)::int AS n FROM experience_post WHERE title='失败经验创建'")).rows[0].n, 0);
    assert.deepEqual((await query('SELECT * FROM club_content WHERE id=$1', [club.id])).rows[0], beforeClub);
    assert.deepEqual((await query('SELECT * FROM experience_post WHERE id=$1', [post.id])).rows[0], beforePost);
  } finally { process.env.UPLOAD_LOCAL_DIR = storageRoot; }
  assert.equal((await getClubContentById(club.id))?.content, "<p>原文</p>");
  assert.equal((await getMyExperiencePost(actor.userId, post.id))?.content, "<p>原文</p>");
});

test("club audit failure rolls back creation and update while recording unreferenced objects", async t => {
  const { actor, clubInput, club } = await editableContentFixture();
  await executeClubContentAction(club.id, actor, club.clubSlug, "publish", { expectedRevision: 1 });
  const before = (await query('SELECT * FROM club_content WHERE id=$1', [club.id])).rows[0];
  const log = t.mock.method(console, "error", () => undefined);
  await query("CREATE FUNCTION fail_club_log() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected club log failure'; END $$");
  await query("CREATE TRIGGER content_failure BEFORE INSERT ON club_content_logs FOR EACH ROW EXECUTE FUNCTION fail_club_log()");
  try {
    await assert.rejects(createClubContent(actor, { ...clubInput, title: "回滚社团" }));
    await assert.rejects(updateClubContent(club.id, actor, club.clubSlug, { expectedRevision: 2, title: "不能覆盖", content: "<p>不能覆盖</p>" }));
    assert.equal((await query("SELECT count(*)::int AS n FROM club_content WHERE title='回滚社团'")).rows[0].n, 0);
    assert.deepEqual((await query('SELECT * FROM club_content WHERE id=$1', [club.id])).rows[0], before);
    assert.equal((await query('SELECT count(*)::int AS n FROM club_content_logs WHERE content_id=$1', [club.id])).rows[0].n, 2);
    const failures = log.mock.calls.filter(call => call.arguments[0] === "[rich-text] uncommitted object");
    assert.equal(failures.length, 2);
    for (const call of failures) assert.notEqual((call.arguments[1] as { storageKey: string }).storageKey, before.content_storage_key);
  } finally { await query("DROP TRIGGER content_failure ON club_content_logs"); await query("DROP FUNCTION fail_club_log()"); }
});

test("experience SQL failure rolls back creation and update while preserving old content", async t => {
  const { actor, post } = await editableContentFixture();
  const before = (await query('SELECT * FROM experience_post WHERE id=$1', [post.id])).rows[0];
  const log = t.mock.method(console, "error", () => undefined);
  await query("CREATE FUNCTION fail_post_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected post failure'; END $$");
  await query("CREATE TRIGGER content_failure BEFORE INSERT OR UPDATE ON experience_post FOR EACH ROW EXECUTE FUNCTION fail_post_write()");
  try {
    await assert.rejects(createExperiencePost(actor.userId, { title: "回滚经验", content: "<p>新</p>" }, contentAdmin));
    await assert.rejects(updateExperiencePost(actor.userId, post.id, { title: "不能覆盖", content: "<p>新</p>" }));
    assert.equal((await query("SELECT count(*)::int AS n FROM experience_post WHERE title='回滚经验'")).rows[0].n, 0);
    assert.deepEqual((await query('SELECT * FROM experience_post WHERE id=$1', [post.id])).rows[0], before);
    assert.equal(log.mock.calls.filter(call => call.arguments[0] === "[rich-text] uncommitted object").length, 2);
  } finally { await query("DROP TRIGGER content_failure ON experience_post"); await query("DROP FUNCTION fail_post_write()"); }
});

test("club scope and experience ownership are denied before object writes", async () => {
  const { actor, clubInput, club, post } = await editableContentFixture();
  const before = await readdir(storageRoot!, { recursive: true });
  const outsider = await fixture();
  const deniedActor = { ...actor, userId: outsider.applicantUserId!, scopedClubSlugs: [] };
  await assert.rejects(createClubContent(deniedActor, clubInput), ClubForbiddenError);
  await assert.rejects(updateClubContent(club.id, deniedActor, club.clubSlug, { expectedRevision: club.revision, content: "<p>越界</p>" }), ClubForbiddenError);
  await assert.rejects(updateClubContent(club.id, actor, "other-club", { expectedRevision: club.revision, content: "<p>越界</p>" }), ClubForbiddenError);
  await assert.rejects(createExperiencePost(actor.userId, { title: "越权", content: "<p>越界</p>" }, actor), /Forbidden/);
  await assert.rejects(updateExperiencePost(randomUUID(), post.id, { content: "<p>越界</p>" }), /文章不存在/);
  assert.deepEqual(await readdir(storageRoot!, { recursive: true }), before);
});

for (const domain of ["club", "experience"] as const) {
  test(domain + " queued edit cannot overwrite a concurrent submission", async t => {
    const { actor, club, post } = await editableContentFixture();
    const table = domain === "club" ? "club_content" : "experience_post";
    const id = domain === "club" ? club.id : post.id;
    const before = (await query('SELECT content_storage_key FROM ' + table + ' WHERE id=$1', [id])).rows[0];
    const blocker = await testPool.connect();
    t.mock.method(console, "error", () => undefined);
    let operation: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query('UPDATE ' + table + " SET status='pending_review' WHERE id=$1", [id]);
      operation = (domain === "club"
        ? updateClubContent(id, actor, club.clubSlug, { expectedRevision: club.revision, content: "<p>过时内容</p>" })
        : updateExperiencePost(actor.userId, id, { content: "<p>过时内容</p>" }))
        .then(() => null, error => error);
      await waitForDatabaseLock('%' + table + '%', 'transactionid');
      await blocker.query("COMMIT");
      const error = await operation;
      assert.ok(domain === "club" ? error instanceof ClubStatusConflictError : error instanceof ExperienceConflictError);
      const fresh = (await query('SELECT status,content_storage_key FROM ' + table + ' WHERE id=$1', [id])).rows[0];
      assert.equal(fresh.status, "pending_review");
      assert.equal(fresh.content_storage_key, before.content_storage_key);
    } finally { await blocker.query("ROLLBACK"); await operation; blocker.release(); }
  });
}

test("club and experience refreshed bodies are sanitized and existing submission remains available", async () => {
  const { actor, club, post } = await editableContentFixture();
  await updateClubContent(club.id, actor, club.clubSlug, { expectedRevision: club.revision, content: "<p>社团新文<script>bad()</script></p>" });
  await updateExperiencePost(actor.userId, post.id, { content: "<p>经验新文<script>bad()</script></p>" });
  assert.equal((await getClubContentById(club.id))?.content, "<p>社团新文</p>");
  assert.equal((await getMyExperiencePost(actor.userId, post.id))?.content, "<p>经验新文</p>");
  await assert.rejects(submitClubContentForReview(club.id, actor.userId), /已退役/);
  const fresh = await getClubContentById(club.id);
  await executeClubContentAction(club.id, actor, club.clubSlug, "publish", { expectedRevision: fresh!.revision });
  await submitExperiencePost(actor.userId, post.id);
  assert.equal((await getClubContentById(club.id))?.status, "published");
  assert.equal((await getMyExperiencePost(actor.userId, post.id))?.status, "pending_review");
});

test("shared question command rejects forged scope, closed answers and cross-tree links", async () => {
  const input = await fixture();
  await query("INSERT INTO role_assignment(user_id,role,scope_type,club_slug) VALUES ($1,'club_admin','club',$2)", [input.applicantUserId!, clubsData[0].id]);
  const actor = { userId: input.applicantUserId!, role: "student_user" as const };
  const question = await executeQuestionCommand({ operation: "ask", competitionId: input.competitionId, title: "契约等价问题", body: "这是用于验证共同契约的合成正文。", roles: ["super_admin"] }, actor);
  assert.ok(question?.id);
  const context = { competitionId: input.competitionId, questionId: question.id };
  await assert.rejects(executeQuestionCommand({ ...context, competitionId: randomUUID(), operation: "answer", body: "跨对象" }, actor), /问题与比赛不匹配/);
  await assert.rejects(executeQuestionCommand({ ...context, operation: "deleteQuestion" }, actor), /无权管理/);
  const admin = { ...actor, roles: ["student_user", "competition_admin"] as Array<"student_user" | "competition_admin">, scopedCompetitionIds: [input.competitionId] };
  const first = await executeQuestionCommand({ ...context, operation: "answer", body: "回答一" }, actor);
  const second = await executeQuestionCommand({ ...context, operation: "answer", body: "回答二" }, actor);
  assert.ok(first?.id && second?.id);
  await Promise.all([first, second].map(answer => executeQuestionCommand({ ...context, operation: "accept", answerId: answer.id }, actor)));
  assert.equal((await query('SELECT count(*)::int AS count FROM answer WHERE question_id=$1 AND is_accepted=true', [question.id])).rows[0].count, 1);
  await executeQuestionCommand({ ...context, operation: "moderate", action: "close" }, admin);
  await assert.rejects(executeQuestionCommand({ ...context, operation: "answer", body: "关闭后提交" }, actor), /已关闭/);
  assert.equal((await query('SELECT answer_count FROM question WHERE id=$1', [question.id])).rows[0].answer_count, 2);
  await assert.rejects(executeQuestionCommand({ ...context, operation: "comment", answerId: randomUUID(), body: "错树" }, actor), /回答与问题不匹配/);
});

test("answer counter failure rolls back the answer and previous acceptance survives an invalid target", async () => {
  const input = await fixture();
  await query("INSERT INTO role_assignment(user_id,role,scope_type,club_slug) VALUES ($1,'club_admin','club',$2)", [input.applicantUserId!, clubsData[0].id]);
  const actor = { userId: input.applicantUserId!, role: "student_user" as const };
  const question = await executeQuestionCommand({ operation: "ask", competitionId: input.competitionId, title: "回滚验证问题", body: "这是用于验证原子写入的合成正文。" }, actor);
  assert.ok(question?.id);
  const context = { competitionId: input.competitionId, questionId: question.id };
  await query(`CREATE FUNCTION fail_qa_counter() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic counter failure'; END $$`);
  await query(`CREATE TRIGGER fail_qa_counter BEFORE UPDATE OF answer_count ON question FOR EACH ROW EXECUTE FUNCTION fail_qa_counter()`);
  try { await assert.rejects(executeQuestionCommand({ ...context, operation: "answer", body: "应回滚" }, actor)); }
  finally { await query('DROP TRIGGER fail_qa_counter ON question'); await query('DROP FUNCTION fail_qa_counter()'); }
  assert.equal((await query('SELECT count(*)::int AS count FROM answer WHERE question_id=$1', [question.id])).rows[0].count, 0);
  const answer = await executeQuestionCommand({ ...context, operation: "answer", body: "正常提交" }, actor);
  assert.ok(answer?.id);
  await executeQuestionCommand({ ...context, operation: "accept", answerId: answer.id }, actor);
  await assert.rejects(executeQuestionCommand({ ...context, operation: "accept", answerId: randomUUID() }, actor), /回答与问题不匹配/);
  assert.equal((await query('SELECT is_accepted FROM answer WHERE id=$1', [answer.id])).rows[0].is_accepted, true);
});

test("public competition summaries bound SQL reads, hide drafts, preserve details and literal filters", async t => {
  const prefix = `summary-${randomUUID()}`;
  const inserted = await query(`INSERT INTO competition(slug,title,category,summary,department,status,description,competition_year)
    SELECT $1 || '-' || n, $1 || '比赛%_' || n, '合成摘要', '简介', '合成学院',
      (CASE WHEN n=106 THEN 'draft' WHEN n=107 THEN 'archived' ELSE 'upcoming' END)::competition_status,
      repeat('较长的合成正文',1000),2026 FROM generate_series(1,107) n RETURNING id`, [prefix]);
  const id = inserted.rows[0].id;
  await query("INSERT INTO competition_faq(competition_id,question,answer) VALUES ($1,'合成问题','合成回答')", [id]);
  await query("INSERT INTO competition_attachment(competition_id,name,storage_key) VALUES ($1,'合成附件','unused-synthetic-key')", [id]);
  getDb();
  const appPool = (globalThis as typeof globalThis & { __competitionPool: Pool }).__competitionPool;
  const originalQuery = appPool.query;
  const statements: string[] = [];
  appPool.query = function(this: Pool, ...args: unknown[]) {
    const config = args[0];
    statements.push(typeof config === "string" ? config : (config as { text: string }).text);
    return Reflect.apply(originalQuery, this, args);
  } as typeof appPool.query;
  try {
    const baseline = (await listCompetitions()).filter(row => row.title.startsWith(prefix));
    const baselineQueries = statements.splice(0);
    const started = performance.now();
    const first = await listPublicCompetitionSummaries({ keyword: prefix, limit: 100 });
    const total = await countPublicCompetitions({ keyword: prefix });
    const summaryDuration = performance.now() - started;
    const summaryQueries = statements.splice(0);
    assert.equal(first.length, 100);
    assert.equal(total, 105);
    assert.equal(summaryQueries.length, 2);
    assert.ok(summaryQueries.every(sql => !/description|competition_faq|competition_attachment|highlights_json/.test(sql)));
    assert.ok(/limit/.test(summaryQueries[0]));
    const second = await listPublicCompetitionSummaries({ keyword: prefix, offset: 100 });
    assert.equal(second.length, 5);
    assert.equal(new Set([...first, ...second].map(row => row.id)).size, 105);
    assert.equal(await countPublicCompetitions({ keyword: prefix, status: "draft" }), 0);
    assert.equal(await countPublicCompetitions({ keyword: prefix, status: "archived" }), 0);
    assert.equal(await countPublicCompetitions({ keyword: prefix, year: 2025 }), 0);
    assert.equal(await countPublicCompetitions({ keyword: prefix + "比赛%_" }), 105);
    const registrationPage = await listPublicCompetitionSummaries({ keyword: prefix, sort: "registration", limit: 30 });
    assert.deepEqual(registrationPage.map(row => row.id), [...first, ...second].sort((a,b) => a.title.localeCompare(b.title,"zh-CN")).slice(0,30).map(row => row.id));
    const years = await listPublicCompetitionYears();
    assert.equal(years.find(row => row.year === 2026)?.total, await countPublicCompetitions({ year: 2026 }));
    assert.deepEqual(Object.keys(first[0]).sort(), [...PUBLIC_COMPETITION_SUMMARY_FIELDS].sort());
    const details = await getCompetitionById(id);
    assert.equal(details?.faqs[0].answer, "合成回答");
    assert.deepEqual(details?.attachments, ["合成附件"]);
    assert.ok(details!.description.length > 1000);
    const visible = baseline.filter(row => row.status !== "draft" && row.status !== "archived");
    assert.deepEqual([...first, ...second].sort((a,b) => a.id.localeCompare(b.id)),
      visible.map(toPublicCompetitionSummary).sort((a,b) => a.id.localeCompare(b.id)));
    t.diagnostic(JSON.stringify({ fixture: "107 competitions, 105 public, 1000 repeated body phrases, 1 FAQ, 1 attachment",
      baselineQueries: baselineQueries.length, summaryAndCountQueries: summaryQueries.length,
      internalDetailBytes: Buffer.byteLength(JSON.stringify(baseline)),
      publicSummaryBytes: Buffer.byteLength(JSON.stringify([...first,...second])),
      summaryFirstPageAndCountMs: Number(summaryDuration.toFixed(2)),
      note: "Local synthetic DB; original public wire already excluded body; no production speedup claim" }));
  } finally {
    appPool.query = originalQuery;
    await query("DELETE FROM competition WHERE slug LIKE $1", [prefix + "%"]);
  }
});

test("featured SQL filters expired rows before pagination and orders dates before names with nulls last", async t => {
  const prefix = `featured-${randomUUID()}`;
  const now: Date = (await query("SELECT CURRENT_TIMESTAMP AS now")).rows[0].now;
  const timestamp = (days: number) => new Date(now.getTime() + days * 86400000).toISOString();
  const base = { status: "registration_open", start: timestamp(-2), end: timestamp(15),
    eventStart: timestamp(16), eventEnd: timestamp(44), created: timestamp(-2) };
  const rows = [
    ...Array.from({ length: 8 }, (_, index) => ({ ...base, title: `A-expired-${index}`, end: now.toISOString() })),
    { ...base, title: "周新报名", start: timestamp(-1) },
    { ...base, title: "中晚开赛", eventStart: timestamp(17) },
    { ...base, title: "周新创建", created: timestamp(-1) },
    { ...base, title: "阿同时间" },
    { ...base, title: "中同时间" },
    { ...base, title: "安缺开赛时间", eventStart: null },
    { ...base, title: "安缺报名时间", start: null },
    { ...base, title: "往期补录", status: "previous_recording" },
    { ...base, title: "即将开始", status: "upcoming" },
    { ...base, title: "进行中", status: "in_progress", end: timestamp(-16) },
    { ...base, title: "结束时间已到", eventEnd: now.toISOString() },
    { ...base, title: "补录已截止", status: "previous_recording", end: now.toISOString() },
    { ...base, title: "即将开始但已截止", status: "upcoming", end: now.toISOString() },
    { ...base, title: "已结束", status: "finished" },
    { ...base, title: "草稿", status: "draft" },
    { ...base, title: "归档", status: "archived" },
  ];
  t.after(() => query("DELETE FROM competition WHERE slug LIKE $1", [prefix + "%"]));
  for (const [index, row] of rows.entries()) {
    await query(`INSERT INTO competition(slug,title,category,summary,department,status,registration_start_at,
      registration_end_at,event_start_at,event_end_at,created_at) VALUES($1,$2,'合成','摘要','学院',$3,$4,$5,$6,$7,$8)`,
    [prefix + index, prefix + row.title, row.status, row.start, row.end, row.eventStart, row.eventEnd, row.created]);
  }
  const queryOptions = { keyword: prefix, sort: "featured" as const };
  const expected = ["周新报名", "中晚开赛", "周新创建", "阿同时间", "中同时间", "安缺开赛时间", "安缺报名时间", "往期补录", "即将开始", "进行中"];
  const titles = (items: Awaited<ReturnType<typeof listPublicCompetitionSummaries>>) => items.map(row => row.title.slice(prefix.length));
  assert.deepEqual(titles(await listPublicCompetitionSummaries({ ...queryOptions, limit: 3 })), expected.slice(0, 3));
  assert.deepEqual(titles(await listPublicCompetitionSummaries({ ...queryOptions, limit: 3, offset: 3 })), expected.slice(3, 6));
  assert.deepEqual(titles(await listPublicCompetitionSummaries({ ...queryOptions, limit: 100 })), expected);
  assert.equal(await countPublicCompetitions(queryOptions), expected.length);
  assert.equal(await countPublicCompetitions({ keyword: prefix }), rows.length - 2);
  assert.ok(titles(await listPublicCompetitionSummaries({ keyword: prefix, sort: "registration", limit: 100 })).includes("结束时间已到"));
});

test("homepage aggregation reads only consumed summaries and preserves featured ordering and honors", async t => {
  const prefix = `000-home-${randomUUID()}`;
  const user = randomUUID();
  await query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3)', [user, "合成人物", `${user}@example.invalid`]);
  await query("INSERT INTO hall_of_fame_entry(user_id,tag,bio,status) VALUES ($1,'合成称号','公开介绍','active')", [user]);
  await query("INSERT INTO award_certificate(user_id,competition_id,competition_title,image_url,status,show_on_homepage) VALUES ($1,'synthetic','合成比赛','/synthetic.png','approved',true)", [user]);
  await query(`INSERT INTO competition(slug,title,category,summary,department,status,description,
    registration_start_at,registration_end_at,event_start_at,event_end_at)
    SELECT $1 || n, $1 || name, '合成','摘要','合成', 'registration_open', repeat('富文本',1000),
      '2099-01-01'::timestamptz + n * interval '1 day', '2099-02-01'::timestamptz,
      '2099-03-01'::timestamptz, '2099-03-02'::timestamptz
    FROM unnest(ARRAY['数模','阿','中','北','安','数据','重','文','陈','吴','赵','周']) WITH ORDINALITY AS names(name,n)`, [prefix]);
  getDb();
  const appPool = (globalThis as typeof globalThis & { __competitionPool: Pool }).__competitionPool;
  const originalQuery = appPool.query;
  const statements: string[] = [];
  appPool.query = function(this: Pool, ...args: unknown[]) {
    const config = args[0];
    statements.push(typeof config === "string" ? config : (config as { text: string }).text);
    return Reflect.apply(originalQuery, this, args);
  } as typeof appPool.query;
  try {
    // Optional measurement uses an exact git-show source copy in a disposable local path.
    // CI needs no historical helper; it always checks the current data/SQL contract.
    const baselinePath = process.env.PORTAL_BASELINE_MODULE;
    let baselineMetrics;
    if (baselinePath) {
      const baselineModule = await import(pathToFileURL(baselinePath).href);
      const started = performance.now();
      const baseline = await baselineModule.getHomepagePortalData();
      baselineMetrics = { queries: statements.length, bytes: Buffer.byteLength(JSON.stringify(baseline)), ms: performance.now()-started };
      statements.length = 0;
    }
    const started = performance.now();
    const data = await getHomepagePortalData();
    const metrics = { queries: statements.length, bytes: Buffer.byteLength(JSON.stringify(data)), ms: performance.now()-started };
    assert.deepEqual(Object.keys(data).sort(), ["featuredCompetitions","awardShowcaseEntries","hallOfFameEntries"].sort());
    assert.equal(data.featuredCompetitions.length, 6);
    assert.ok(data.featuredCompetitions.every(row => row.status !== "draft" && row.status !== "archived"));
    assert.deepEqual(data.featuredCompetitions.map(row => row.title),
      ["周", "赵", "吴", "陈", "文", "重"].map(title => prefix + title));
    assert.ok(data.hallOfFameEntries.some(row => row.userId === user));
    assert.ok(data.awardShowcaseEntries.some(row => row.userId === user));
    assert.ok(statements.every(sql => !/competition_faq|competition_attachment|competition_notice|description_storage_key/.test(sql)));
    assert.ok(statements.some(sql => /limit/.test(sql) && /competition/.test(sql)));
    t.diagnostic(JSON.stringify({ fixture: "12 Chinese-title competitions, one active person, one approved displayed award", baselineSource: baselinePath ? "b74a5e0 homepage-repository.ts" : null, baseline: baselineMetrics, current: metrics, note: "Local fixture and one sample; includes no browser/production claim" }));
  } finally {
    appPool.query = originalQuery;
    await query("DELETE FROM competition WHERE slug LIKE $1", [prefix + "%"]);
    await query('DELETE FROM "user" WHERE id=$1', [user]);
  }
});


test("active hall set query preserves rows, nulls, order and privacy at fixed query count", async t => {
  const { listActive } = await import("@/server/repositories/hall-of-fame-repository");
  const { getHallOfFameEntries } = await import("@/server/repositories/profile-repository");
  getDb();
  const appPool = (globalThis as typeof globalThis & { __competitionPool: Pool }).__competitionPool;
  const original = appPool.query;
  const statements: string[] = [];
  appPool.query = function(this: Pool, ...args: unknown[]) {
    statements.push(typeof args[0] === "string" ? args[0] : (args[0] as {text:string}).text);
    return Reflect.apply(original, this, args);
  } as typeof appPool.query;
  const prefix = `hall-perf-${randomUUID()}`;
  const userIds: string[] = [];
  const orphan = randomUUID();
  try {
    for (const size of [0, 1, 32, 256]) {
      await query('DELETE FROM "user" WHERE email LIKE $1', [prefix+"%"]);
      userIds.length = 0;
      const users = await query(`INSERT INTO "user"(name,email,image,college) SELECT '集合人物'||n,$1||n||'@example.invalid',NULL,NULL FROM generate_series(1,$2) n RETURNING id`, [prefix,size]);
      userIds.push(...users.rows.map(row => row.id));
      await query("INSERT INTO hall_of_fame_entry(user_id,tag,bio,status,display_order) SELECT id,'称号','简介','active',0 FROM \"user\" WHERE email LIKE $1", [prefix+"%"]);
      const metrics: Record<string, unknown> = { size };
      let baselineRows;
      if (process.env.HALL_BASELINE_MODULE) {
        const imported = await import(pathToFileURL(process.env.HALL_BASELINE_MODULE).href);
        const baseline = imported.default ?? imported;
        statements.length = 0;
        const started = performance.now();
        baselineRows = await baseline.listActive();
        metrics.baseline = {queries:statements.length,bytes:Buffer.byteLength(JSON.stringify(baselineRows)),ms:performance.now()-started};
      }
      statements.length = 0;
      const started = performance.now();
      const rows = await listActive();
      metrics.current = {queries:statements.length,bytes:Buffer.byteLength(JSON.stringify(rows)),ms:performance.now()-started};
      assert.equal(statements.length,1);
      assert.match(statements[0],/left join/i);
      assert.ok(!/password_hash|email|phone|student_no/i.test(statements[0]));
      assert.equal(rows.filter(row=>userIds.includes(row.userId)).length,size);
      assert.ok(rows.every((row,index)=>index===0 || rows[index-1].displayOrder<=row.displayOrder));
      assert.ok(rows.filter(row=>userIds.includes(row.userId)).every(row=>row.userImage===null && row.college===null));
      if (baselineRows) assert.deepEqual([...rows].sort((a,b)=>a.id.localeCompare(b.id)),[...baselineRows].sort((a: {id:string},b: {id:string})=>a.id.localeCompare(b.id)));
      t.diagnostic(JSON.stringify(metrics));
    }
    const id=userIds[0];
    await query("INSERT INTO user_profile(user_id,public_show_avatar,public_show_college_major,public_show_titles) VALUES ($1,false,false,false)",[id]);
    await query('UPDATE "user" SET image=$2,college=$3 WHERE id=$1',[id,"/synthetic.png","隐藏学院"]);
    // user_id 唯一后，同一用户不能同时有 active 与 candidate；用独立用户验证 candidate 不进入公开集合。
    const candidate=await query('INSERT INTO "user"(name,email) VALUES ($1,$2) RETURNING id',["不公开候选人",`${prefix}candidate@example.invalid`]);
    const candidateId=candidate.rows[0].id as string;
    await query("INSERT INTO hall_of_fame_entry(user_id,tag,status) VALUES ($1,'不公开','candidate')",[candidateId]);
    statements.length=0;
    const publicRows=await getHallOfFameEntries();
    assert.equal(statements.length,1);
    assert.ok(!/password_hash|email|phone|student_no/i.test(statements[0]));
    const publicRow=publicRows.find(row=>row.userId===id)!;
    assert.equal(publicRow.userImage,null);assert.equal(publicRow.college,null);assert.equal(publicRow.tag,"");
    assert.equal(publicRows.filter(row=>row.userId===id).length,1);
    assert.equal(publicRows.filter(row=>row.userId===candidateId).length,0);
    // The normal FK prevents orphans. Disable triggers only inside this disposable test transaction.
    const client=await testPool.connect();
    try {
      await client.query("BEGIN");await client.query("SET LOCAL session_replication_role = replica");
      await client.query("INSERT INTO hall_of_fame_entry(id,user_id,tag,status) VALUES ($1,$2,'缺用户','active')",[orphan,randomUUID()]);
      await client.query("COMMIT");
    } catch(error) {await client.query("ROLLBACK");throw error;} finally {client.release();}
    const missing=(await listActive()).find(row=>row.id===orphan)!;
    assert.equal(missing.userName,"");assert.equal(missing.userImage,null);assert.equal(missing.college,null);
  } finally {
    appPool.query=original;
    await query("DELETE FROM hall_of_fame_entry WHERE id=$1",[orphan]);
    await query('DELETE FROM "user" WHERE email LIKE $1',[prefix+"%"]);
  }
});

test("award gallery resolves 1000 certificates in bulk and preserves object versions and revocation", async (t) => {
  const input = await fixture();
  const competition = input.competitionId, user = input.applicantUserId!;
  const key = (n: number, variant = "thumb") => `uploads/public/award/${competition}/${n}-${variant}.png`;
  getDb();
  const appPool = (globalThis as typeof globalThis & { __competitionPool: Pool }).__competitionPool;
  const original = appPool.query;
  const statements: string[] = [];
  const assetRows: number[] = [];
  appPool.query = function(this: Pool, ...args: unknown[]) {
    const statement = typeof args[0] === "string" ? args[0] : (args[0] as { text: string }).text;
    statements.push(statement);
    const result = Reflect.apply(original, this, args);
    return /AS images FROM award_certificate/.test(statement)
      ? result.then((response: { rows: unknown[] }) => {
        assetRows.push(response.rows.length);
        return response;
      })
      : result;
  } as typeof appPool.query;
  try {
    for (const size of [1, 100, 1000]) {
      await query("DELETE FROM award_certificate WHERE competition_id=$1", [competition]);
      await query(`INSERT INTO award_certificate(user_id,competition_id,competition_title,status,image_url,image_thumb_url,image_large_url)
        SELECT $1::uuid,$2::text,'批量合成奖状','approved',
          'uploads/public/award/'||$2||'/'||n||'-original.png',
          'uploads/public/award/'||$2||'/'||n||'-thumb.png',
          '/api/uploads?key=uploads%2Fpublic%2Faward%2F'||$2||'%2F'||n||'-large.png'
        FROM generate_series(1,$3) n`, [user, competition, size]);
      statements.length = 0;
      const started = performance.now();
      const result = await resolvePublicAssetUrls({ awards: await listApprovedAwardsForGallery() });
      result.awards = await filterCurrentlyApprovedAwards(result.awards);
      const own = result.awards.filter(row => row.competitionId === competition);
      assert.equal(own.length, size);
      assert.ok(own.every(row => row.imageUrl.startsWith("/api/portal/assets?") && row.imageLargeUrl?.startsWith("/api/portal/assets?")));
      assert.equal(statements.length, 4); // Gallery, members, asset batch and final current approval check.
      assert.ok(statements.every(statement => !/jsonb_agg|md5\(/i.test(statement)));
      t.diagnostic(JSON.stringify({ evidence: "award-gallery-bulk", certificates: size, queries: statements.length, durationMs: performance.now() - started, pool: getDatabasePoolMetrics() }));
      for (const variant of ["thumb", "large"]) {
        const expected = await getPublicAssetVersion(key(1, variant));
        assert.ok(expected);
        const resolved = await resolvePublicAssetUrls({ imageUrl: key(1, variant) });
        assert.equal(new URL(resolved.imageUrl, "http://localhost").searchParams.get("version"), expected);
      }
    }
    const shared = key(1);
    const legacy = `https://example.invalid/api/uploads?key=${encodeURIComponent(shared).replace("1-thumb", "%2531-thumb")}`;
    await query(`INSERT INTO award_certificate(user_id,competition_id,competition_title,status,image_url)
      VALUES($1,$2,'同对象第二个合法引用','approved',$3),
            ($1,$2,'待审核引用','pending',$4),
            ($1,$2,'前缀相同但不同对象','approved',$4 || '.bak')`, [user, competition, legacy, shared]);
    const before = await getPublicAssetVersion(shared);
    assert.equal((await getAssetReferences(shared)).length, 3);
    assetRows.length = 0;
    const bulk = await resolvePublicAssetUrls({ imageUrl: shared, imageLargeUrl: `/api/uploads?key=${encodeURIComponent(shared)}` });
    assert.deepEqual(assetRows, [2]);
    assert.equal(new URL(bulk.imageUrl, "http://localhost").searchParams.get("version"), before);
    assert.equal(bulk.imageUrl, bulk.imageLargeUrl);
    await query("DELETE FROM award_certificate WHERE competition_title='同对象第二个合法引用' AND competition_id=$1", [competition]);
    assert.notEqual(await getPublicAssetVersion(shared), before);
    await query("UPDATE award_certificate SET status='rejected' WHERE competition_id=$1", [competition]);
    assert.deepEqual(await resolvePublicAssetUrls({ imageUrl: shared, imageLargeUrl: key(1, "large") }), { imageUrl: "", imageLargeUrl: "" });
    await query(`UPDATE award_certificate SET status='approved',image_thumb_url=$2
      WHERE competition_id=$1 AND competition_title='批量合成奖状'`, [competition, key(9999)]);
    assert.equal((await resolvePublicAssetUrls({ imageUrl: shared })).imageUrl, "");
    const cross = `uploads/public/award/${randomUUID()}/cross.png`;
    await query("UPDATE award_certificate SET image_url=$2 WHERE competition_id=$1", [competition, cross]);
    assert.equal((await resolvePublicAssetUrls({ imageUrl: cross })).imageUrl, "");
    assert.equal((await resolvePublicAssetUrls({ imageUrl: key(9998) })).imageUrl, "");
    assert.equal((await resolvePublicAssetUrls({ imageUrl: shared.replace('/public/', '/private/') })).imageUrl, "");
    for (const table of ["award_certificate", "award_certificate_member"]) {
      appPool.query = function(this: Pool, ...args: unknown[]) {
        const statement = typeof args[0] === "string" ? args[0] : (args[0] as { text: string }).text;
        if (statement.includes(`\"${table}\"`)) return Promise.reject(new Error("synthetic gallery database failure"));
        return Reflect.apply(original, this, args);
      } as typeof appPool.query;
      await assert.rejects(listApprovedAwardsForGallery());
    }
  } finally {
    appPool.query = original;
    await query("DELETE FROM award_certificate WHERE competition_id=$1", [competition]);
    await query("DELETE FROM competition WHERE id=$1", [competition]);
    await query('DELETE FROM "user" WHERE id=$1', [user]);
  }
});

test("award gallery final approval check drops all metadata after concurrent withdrawal or deletion", async () => {
  const input = await fixture();
  const award = randomUUID();
  const key = `uploads/public/award/${input.competitionId}/withdrawal.png`;
  await query(`INSERT INTO award_certificate(id,user_id,competition_id,competition_title,status,image_url)
    VALUES($1,$2,$3,'撤回时序奖状','approved',$4)`, [award, input.applicantUserId, input.competitionId, key]);
  await query(`INSERT INTO award_certificate_member(award_certificate_id,user_id,status)
    VALUES($1,$2,'verified')`, [award, input.applicantUserId]);
  try {
    // The route reads gallery and members, resolves assets, then performs its final eligibility read.
    for (const phase of ['before-assets', 'after-assets']) {
      for (const status of ['pending', 'rejected']) {
        await query("UPDATE award_certificate SET status='approved' WHERE id=$1", [award]);
        const stale = (await listApprovedAwardsForGallery()).filter(row => row.id === award);
        assert.equal(stale.length, 1);
        assert.ok(stale[0].memberNames.length);
        if (phase === 'before-assets') await query('UPDATE award_certificate SET status=$2 WHERE id=$1', [award, status]);
        const resolved = await resolvePublicAssetUrls({ awards: stale });
        assert.equal(Boolean(resolved.awards[0].imageUrl), phase === 'after-assets');
        if (phase === 'after-assets') await query('UPDATE award_certificate SET status=$2 WHERE id=$1', [award, status]);
        assert.deepEqual(await filterCurrentlyApprovedAwards(resolved.awards), []);
      }
    }
    await query("UPDATE award_certificate SET status='approved' WHERE id=$1", [award]);
    const visible = (await listApprovedAwardsForGallery()).filter(row => row.id === award);
    assert.deepEqual(await filterCurrentlyApprovedAwards(visible), visible);
    await query('DELETE FROM award_certificate WHERE id=$1', [award]);
    assert.deepEqual(await filterCurrentlyApprovedAwards(visible), []);
    assert.deepEqual(await filterCurrentlyApprovedAwards([]), []);
    getDb();
    const appPool = (globalThis as typeof globalThis & { __competitionPool: Pool }).__competitionPool;
    const original = appPool.query;
    appPool.query = (() => Promise.reject(new Error('synthetic final eligibility failure'))) as typeof appPool.query;
    try { await assert.rejects(filterCurrentlyApprovedAwards(visible)); }
    finally { appPool.query = original; }
  } finally {
    await query('DELETE FROM award_certificate WHERE id=$1', [award]);
    await query('DELETE FROM competition WHERE id=$1', [input.competitionId]);
    await query('DELETE FROM "user" WHERE id=$1', [input.applicantUserId]);
  }
});

test("award asset resolution splits more than 100 competition buckets without changing versions", async () => {
  const input = await fixture();
  const prefix = `batch-assets-${randomUUID()}`;
  const competitions = (await query(`INSERT INTO competition(slug,title,category,summary,department,status)
    SELECT $1||n,'批次比赛','合成','摘要','学院','upcoming' FROM generate_series(1,205) n RETURNING id`, [prefix])).rows;
  const keys = competitions.map(row => `uploads/public/award/${row.id}/thumb.png`);
  await query(`INSERT INTO award_certificate(user_id,competition_id,competition_title,status,image_url)
    SELECT $1,id::text,'批次奖状','approved','uploads/public/award/'||id||'/thumb.png'
    FROM competition WHERE slug LIKE $2`, [input.applicantUserId, prefix + '%']);
  getDb();
  const appPool = (globalThis as typeof globalThis & { __competitionPool: Pool }).__competitionPool;
  const original = appPool.query;
  let queries = 0;
  appPool.query = function(this: Pool, ...args: unknown[]) {
    queries++;
    return Reflect.apply(original, this, args);
  } as typeof appPool.query;
  try {
    const result = await resolvePublicAssetUrls(keys.map(imageUrl => ({ imageUrl })));
    assert.equal(queries, 3);
    assert.ok(result.every(row => row.imageUrl.startsWith('/api/portal/assets?')));
    for (const index of [0, 100, 200, 204]) {
      assert.equal(new URL(result[index].imageUrl, 'http://localhost').searchParams.get('version'), await getPublicAssetVersion(keys[index]));
    }
  } finally {
    appPool.query = original;
    await query('DELETE FROM award_certificate WHERE competition_id IN (SELECT id::text FROM competition WHERE slug LIKE $1)', [prefix + '%']);
    await query('DELETE FROM competition WHERE slug LIKE $1 OR id=$2', [prefix + '%', input.competitionId]);
    await query('DELETE FROM "user" WHERE id=$1', [input.applicantUserId]);
  }
});

test("public asset resolution shares one bucket lookup across all eighty avatar URLs", async () => {
  const user = randomUUID();
  await query('INSERT INTO "user"(id,name,email) VALUES($1,\'合成人物\',$2)', [user, `${user}@example.invalid`]);
  getDb();
  const appPool = (globalThis as typeof globalThis & { __competitionPool: Pool }).__competitionPool;
  const original = appPool.query;
  let active = 0, peak = 0, calls = 0;
  appPool.query = function(this: Pool, ...args: unknown[]) {
    calls++;
    active++;
    peak = Math.max(peak, active);
    return Reflect.apply(original, this, args).finally(() => { active--; });
  } as typeof appPool.query;
  try {
    const data = Array.from({ length: 80 }, (_, index) => ({ image: `uploads/private/avatar/user-${user}/${index}.png` }));
    const result = await resolvePublicAssetUrls(data);
    assert.ok(result.every(row => row.image === ""));
    assert.equal(peak, 1);
    assert.equal(calls, 1);
    assert.equal(active, 0);
  } finally {
    appPool.query = original;
    await query('DELETE FROM "user" WHERE id=$1', [user]);
  }
});

test("database pool metrics include queued acquisition time and preserve callback and transaction clients", async () => {
  getDb();
  const appPool = (globalThis as typeof globalThis & { __competitionPool: Pool }).__competitionPool;
  const before = getDatabasePoolMetrics()!;
  const clients = [];
  try {
    for (let index = 0; index < appPool.options.max!; index++) clients.push(await appPool.connect());
    const waiting = appPool.query("SELECT 1");
    assert.equal(getDatabasePoolMetrics()!.waiting, 1);
    assert.equal(getDatabasePoolMetrics()!.peak.active, appPool.options.max);
    assert.ok(getDatabasePoolMetrics()!.peak.waiting >= 1);
    await new Promise(resolve => setTimeout(resolve, 40));
    clients.pop()!.release();
    await waiting;
    assert.ok(getDatabasePoolMetrics()!.acquisition.totalMs - before.acquisition.totalMs >= 30);
    clients.push(await appPool.connect());
    const timeout = appPool.options.connectionTimeoutMillis;
    const errors = getDatabasePoolMetrics()!.acquisition.errors;
    appPool.options.connectionTimeoutMillis = 40;
    try {
      await assert.rejects(appPool.connect(), /timeout/i);
      assert.equal(getDatabasePoolMetrics()!.acquisition.errors, errors + 1);
    } finally { appPool.options.connectionTimeoutMillis = timeout; }
  } finally { for (const client of clients) client.release(); }
  await new Promise<void>((resolve, reject) => appPool.connect((error, client, release) => {
    if (error) return reject(error);
    client!.query("SELECT 1").then(() => { release(); resolve(); }, error => { release(); reject(error); });
  }));
  await getDb().transaction(tx => tx.execute(sql`SELECT 1`));
  assert.equal(getDatabasePoolMetrics()!.active, 0);
});

test("public cache generation changes when featured deadlines pass without database writes", async () => {
  const { getPublicPortalGeneration } = await import("@/server/services/public-portal-service");
  const id = randomUUID();
  await query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES($1::uuid,$1::text,'到期缓存比赛','合成','摘要','学院','registration_open')", [id]);
  try {
    for (const column of ["registration_end_at", "event_end_at"]) {
      await query(`UPDATE competition SET ${column}=clock_timestamp()+interval '1 second' WHERE id=$1`, [id]);
      const snapshot = await query("SELECT status,updated_at,registration_end_at,event_end_at FROM competition WHERE id=$1", [id]);
      const before = await Promise.all([getPublicPortalGeneration("homepage"), getPublicPortalGeneration("competitions")]);
      assert.equal((await listPublicCompetitionSummaries({ keyword: "到期缓存比赛", sort: "featured" })).length, 1);
      await query("SELECT pg_sleep(1.1)");
      const after = await Promise.all([getPublicPortalGeneration("homepage"), getPublicPortalGeneration("competitions")]);
      assert.ok(after.every((generation, index) => generation !== before[index]));
      assert.equal((await listPublicCompetitionSummaries({ keyword: "到期缓存比赛", sort: "featured" })).length, 0);
      assert.deepEqual((await query("SELECT status,updated_at,registration_end_at,event_end_at FROM competition WHERE id=$1", [id])).rows, snapshot.rows);
      await query(`UPDATE competition SET ${column}=NULL WHERE id=$1`, [id]);
    }
  } finally { await query("DELETE FROM competition WHERE id=$1", [id]); }
});

test("public cache generation changes with publication, visibility and contact updates", async () => {
  const {getPublicPortalGeneration}=await import("@/server/services/public-portal-service");
  const user=randomUUID(), competition=randomUUID(), content=randomUUID();
  await query('INSERT INTO "user"(id,name,email) VALUES($1,$2,$3)',[user,"缓存合成人物",user+"@example.invalid"]);
  await query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES($1::uuid,$1::text,'缓存比赛','合成','摘要','学院','upcoming')",[competition]);
  try {
    const before=await getPublicPortalGeneration("competitions");
    await query("UPDATE competition SET title='缓存已更新',updated_at=now() WHERE id=$1",[competition]);
    assert.notEqual(await getPublicPortalGeneration("competitions"),before);
    const published=await getPublicPortalGeneration("competitions");
    await query("UPDATE competition SET status='archived' WHERE id=$1",[competition]);
    assert.notEqual(await getPublicPortalGeneration("competitions"),published);
    await query("INSERT INTO hall_of_fame_entry(user_id,tag,status) VALUES($1,'合成','active')",[user]);
    const visible=await getPublicPortalGeneration("hall-of-fame");
    await query("INSERT INTO user_profile(user_id,public_show_avatar) VALUES($1,false)",[user]);
    assert.notEqual(await getPublicPortalGeneration("hall-of-fame"),visible);
    const club=clubsData[0].id;
    await query("INSERT INTO club_content(id,club_slug,author_id,content_type,title,status) VALUES($1,$2,$3,'activity','缓存活动','published')",[content,club,user]);
    const active=await getPublicPortalGeneration("clubs");
    await query("UPDATE club_content SET archived_at=now() WHERE id=$1",[content]);
    assert.notEqual(await getPublicPortalGeneration("clubs"),active);
  } finally { await query("DELETE FROM competition WHERE id=$1",[competition]); await query('DELETE FROM "user" WHERE id=$1',[user]); }
});

test("asset admission requires live references, matching buckets and current publication of every variant", async () => {
  const user=randomUUID(); const id=randomUUID(); const clubId=randomUUID();
  await query('INSERT INTO "user"(id,name,email) VALUES ($1,\'素材合成人物\',$2)',[user,`${user}@example.invalid`]);
  const keys=['original','thumb','large'].map(name => `uploads/public/award/synthetic-asset/${name}.png`);
  await query("INSERT INTO award_certificate(id,user_id,competition_id,competition_title,image_url,image_thumb_url,image_large_url) VALUES ($1,$2,'synthetic-asset','合成比赛',$3,$4,$5)",[id,user,...keys]);
  const club=clubsData[0].id; const cover=`uploads/public/club/${club}/cover.png`;
  await query("INSERT INTO club_content(id,club_slug,author_id,content_type,title,cover_image,status) VALUES ($1,$2,$3,'activity','合成活动',$4,'pending_review')",[clubId,club,user,cover]);
  try {
    assert.equal(await getPublicAssetVersion(keys[0]),null);
    assert.equal(await getPublicAssetVersion(cover),null);
    await query("UPDATE award_certificate SET status='approved' WHERE id=$1",[id]);
    const versions=await Promise.all(keys.map(getPublicAssetVersion));
    assert.ok(versions.every(Boolean));
    assert.equal(await getPublicAssetVersion('uploads/public/award/synthetic-asset/unreferenced.png'),null);
    const cross='uploads/public/award/other-competition/cross.png';
    await query('UPDATE award_certificate SET image_url=$2 WHERE id=$1',[id,cross]);
    assert.equal(await getPublicAssetVersion(cross),null);
    assert.equal(await getPublicAssetVersion(keys[0]),null);
    await query("UPDATE award_certificate SET status='rejected' WHERE id=$1",[id]);
    for (const key of keys) assert.equal(await getPublicAssetVersion(key),null);
    await query("UPDATE club_content SET status='published' WHERE id=$1",[clubId]);
    assert.ok(await getPublicAssetVersion(cover));
    await query("UPDATE club_content SET cover_image=null WHERE id=$1",[clubId]);
    assert.equal(await getPublicAssetVersion(cover),null);
    await query("UPDATE club_content SET cover_image=$2,status='offline' WHERE id=$1",[clubId,cover]);
    assert.equal(await getPublicAssetVersion(cover),null);
    assert.equal(await getPublicAssetVersion(`uploads/private/registration/user-${user}/hidden.png`),null);
  } finally { await query('DELETE FROM club_content WHERE id=$1',[clubId]); await query('DELETE FROM "user" WHERE id=$1',[user]); }
});

test("public asset references track notices, attachments, avatar visibility and experience publication", async () => {
  const user=randomUUID(), competition=randomUUID(), notice=randomUUID(), post=randomUUID();
  const avatar=`uploads/private/avatar/user-${user}/avatar.png`;
  const cover=`uploads/private/experience_cover/user-${user}/cover.png`;
  const attachment=`uploads/public/competition/${competition}/guide.pdf`;
  const image=`uploads/public/notice/${competition}/notice.png`;
  await query('INSERT INTO "user"(id,name,email,image) VALUES($1,$2,$3,$4)',[user,"素材范围合成",user+"@example.invalid",avatar]);
  await query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES($1::uuid,$1::text,'素材比赛','合成','摘要','学院','upcoming')",[competition]);
  try {
    await query("INSERT INTO competition_attachment(competition_id,name,storage_key,visibility) VALUES($1,'说明',$2,'public')",[competition,attachment]);
    const version=await getPublicAssetVersion(attachment); assert.ok(version);
    await query("UPDATE competition_attachment SET visibility='admin_only' WHERE competition_id=$1",[competition]);
    assert.equal(await getPublicAssetVersion(attachment),null);
    await query("UPDATE competition_attachment SET visibility='public' WHERE competition_id=$1",[competition]);
    await query("UPDATE competition SET status='draft' WHERE id=$1",[competition]);
    assert.equal(await getPublicAssetVersion(attachment),null);
    await query("INSERT INTO competition_notice(id,competition_id,title,content,status) VALUES($1,$2,'素材通知',$3,'published')",[notice,competition,`<p><img src="/api/uploads?key=${encodeURIComponent(image)}"></p>`]);
    assert.ok(await getPublicAssetVersion(image));
    await query("UPDATE competition_notice SET expires_at=now()-interval '1 second' WHERE id=$1",[notice]);
    assert.equal(await getPublicAssetVersion(image),null);
    assert.equal(await getPublicAssetVersion(avatar),null);
    await query("INSERT INTO hall_of_fame_entry(user_id,status,tag,bio) VALUES($1,'active','合成','合成简介')",[user]);
    assert.ok(await getPublicAssetVersion(avatar));
    await query("INSERT INTO user_profile(user_id,public_show_avatar) VALUES($1,false)",[user]);
    assert.equal(await getPublicAssetVersion(avatar),null);
    await query("UPDATE user_profile SET public_show_avatar=true WHERE user_id=$1",[user]);
    await query("UPDATE hall_of_fame_entry SET status='hidden' WHERE user_id=$1",[user]);
    assert.equal(await getPublicAssetVersion(avatar),null);
    await query("INSERT INTO experience_post(id,user_id,title,cover_image,status) VALUES($1,$2,'封面',$3,'published')",[post,user,cover]);
    assert.ok(await getPublicAssetVersion(cover));
    await query("UPDATE experience_post SET status='offline' WHERE id=$1",[post]);
    assert.equal(await getPublicAssetVersion(cover),null);
    assert.equal(await getPublicAssetVersion(`uploads/private/avatar/user-${randomUUID()}/avatar.png`),null);
  } finally {
    await query("DELETE FROM competition WHERE id=$1",[competition]);
    await query('DELETE FROM "user" WHERE id=$1',[user]);
  }
});

async function passwordResetFixture() {
  const { buildPasswordResetIdentifier, hashPasswordResetCode } = await import("@/lib/auth/password-reset");
  const userId = randomUUID(), email = `${userId}@example.invalid`, token = randomUUID();
  const identifier = buildPasswordResetIdentifier(email);
  await query('INSERT INTO "user" (id,name,email,password_hash) VALUES ($1,$2,$3,$4)', [userId, "密码重置回归用户", email, "unchanged-synthetic-hash"]);
  await query("INSERT INTO auth_verification_token (identifier,token,expires) VALUES ($1,$2,now()+interval '5 minutes')", [identifier, hashPasswordResetCode(token)]);
  return { userId, email, token, identifier };
}

async function resetPassword(fixture: Awaited<ReturnType<typeof passwordResetFixture>>, password: string, token = fixture.token) {
  const { POST } = await import("@/app/api/auth/reset-password/route");
  const response = await POST(new Request("http://localhost:3000/api/auth/reset-password", {
    method: "POST",
    headers: { origin: "http://localhost:3000", "content-type": "application/json", cookie: "competition_csrf_token=reset-regression", "x-csrf-token": "reset-regression" },
    body: JSON.stringify({ email: fixture.email, token, password, confirmPassword: password }),
  }));
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.match(response.headers.get("cache-control") ?? "", /private.*no-store/);
  return response;
}

async function waitForBlockedPasswordResets(count: number) {
  // A held user row lock makes the race reproducible: both requests have passed
  // the preflight reads and bcrypt before either can finish its transaction.
  const { setTimeout: delay } = await import("node:timers/promises");
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await query("SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'");
    if (result.rows[0].count >= count) return;
    await delay(25);
  }
  assert.fail(`Expected ${count} password reset transaction(s) to reach the row lock`);
}

for (const separateTokens of [false, true]) {
  test(`password reset concurrency has one committed write and event with ${separateTokens ? "different" : "the same"} tokens`, async () => {
    const fixture = await passwordResetFixture();
    const { hashPasswordResetCode } = await import("@/lib/auth/password-reset");
    const secondToken = separateTokens ? randomUUID() : fixture.token;
    if (separateTokens) await query("INSERT INTO auth_verification_token (identifier,token,expires) VALUES ($1,$2,now()+interval '5 minutes')", [fixture.identifier, hashPasswordResetCode(secondToken)]);
    await query("CREATE TABLE reset_write_audit (user_id uuid, transaction_id bigint)");
    await query("CREATE FUNCTION audit_reset_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO reset_write_audit VALUES (NEW.id,txid_current()); RETURN NEW; END $$");
    await query('CREATE TRIGGER audit_reset_write AFTER UPDATE OF password_hash ON "user" FOR EACH ROW EXECUTE FUNCTION audit_reset_write()');
    const blocker = await testPool.connect();
    let pending: Promise<Response[]> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query('SELECT id FROM "user" WHERE id=$1 FOR UPDATE', [fixture.userId]);
      const passwords = ["synthetic-race-password-12", "synthetic-race-password-34"];
      pending = Promise.all(passwords.map((password, index) => resetPassword(fixture, password, index ? secondToken : fixture.token)));
      await waitForBlockedPasswordResets(2);
      await blocker.query("COMMIT");
      const responses = await pending;
      assert.deepEqual(responses.map(response => response.status).sort(), [200, 400]);
      assert.equal((await query("SELECT count(*)::int AS count FROM reset_write_audit WHERE user_id=$1", [fixture.userId])).rows[0].count, 1);
      const { compare } = await import("bcryptjs");
      const passwordHash = (await query('SELECT password_hash FROM "user" WHERE id=$1', [fixture.userId])).rows[0].password_hash;
      for (const [index, password] of passwords.entries()) assert.equal(await compare(password, passwordHash), responses[index].status === 200);
      assert.equal((await query("SELECT count(*)::int AS count FROM event_log WHERE event_type='auth.password_reset.completed' AND user_id=$1", [fixture.userId])).rows[0].count, 1);
      assert.equal((await query("SELECT count(*)::int AS count FROM auth_verification_token WHERE identifier=$1", [fixture.identifier])).rows[0].count, 0);
      assert.equal((await resetPassword(fixture, passwords[0])).status, 400);
    } finally {
      await blocker.query("ROLLBACK"); blocker.release();
      await pending;
      await query('DROP TRIGGER audit_reset_write ON "user"');
      await query("DROP FUNCTION audit_reset_write()");
      await query("DROP TABLE reset_write_audit");
    }
  });
}

test("failed password write rolls back token consumption and permits a later retry", async () => {
  const fixture = await passwordResetFixture();
  await query("CREATE FUNCTION fail_reset_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic reset write failure'; END $$");
  await query('CREATE TRIGGER fail_reset_write BEFORE UPDATE OF password_hash ON "user" FOR EACH ROW EXECUTE FUNCTION fail_reset_write()');
  try {
    assert.equal((await resetPassword(fixture, "synthetic-retry-password-12")).status, 500);
    assert.equal((await query('SELECT password_hash FROM "user" WHERE id=$1', [fixture.userId])).rows[0].password_hash, "unchanged-synthetic-hash");
    assert.equal((await query("SELECT count(*)::int AS count FROM auth_verification_token WHERE identifier=$1", [fixture.identifier])).rows[0].count, 1);
    assert.equal((await query("SELECT count(*)::int AS count FROM event_log WHERE event_type='auth.password_reset.completed' AND user_id=$1", [fixture.userId])).rows[0].count, 0);
  } finally {
    await query('DROP TRIGGER fail_reset_write ON "user"');
    await query("DROP FUNCTION fail_reset_write()");
  }
  assert.equal((await resetPassword(fixture, "synthetic-retry-password-12")).status, 200);
});

for (const change of ["expired", "disabled"] as const) {
  test(`password reset rechecks ${change} state after hashing and lock waits`, async () => {
    const fixture = await passwordResetFixture();
    const blocker = await testPool.connect();
    let pending: Promise<Response> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query('SELECT id FROM "user" WHERE id=$1 FOR UPDATE', [fixture.userId]);
      pending = resetPassword(fixture, "synthetic-recheck-password-12");
      await waitForBlockedPasswordResets(1);
      if (change === "expired") await query("UPDATE auth_verification_token SET expires=clock_timestamp()-interval '1 second' WHERE identifier=$1", [fixture.identifier]);
      else await blocker.query('UPDATE "user" SET status=\'disabled\' WHERE id=$1', [fixture.userId]);
      await blocker.query("COMMIT");
      assert.equal((await pending).status, 400);
      assert.equal((await query('SELECT password_hash FROM "user" WHERE id=$1', [fixture.userId])).rows[0].password_hash, "unchanged-synthetic-hash");
      assert.equal((await query("SELECT count(*)::int AS count FROM auth_verification_token WHERE identifier=$1", [fixture.identifier])).rows[0].count, 1);
      assert.equal((await query("SELECT count(*)::int AS count FROM event_log WHERE event_type='auth.password_reset.completed' AND user_id=$1", [fixture.userId])).rows[0].count, 0);
    } finally {
      await blocker.query("ROLLBACK"); blocker.release(); await pending;
    }
  });
}


test("export scan preserves latest-result dedupe across page boundaries and enforces final/scanned limits", async () => {
  const { listApplicationsForExport } = await import("@/server/repositories/application-repository");
  const input = await fixture();
  const original = await submitApplicationService(input, { id: input.applicantUserId });
  await query("DELETE FROM registration WHERE registration_no=$1", [original.id]);
  const [{ id: versionId }] = (await query("SELECT v.id FROM registration_form_version v JOIN registration_form f ON f.id=v.form_id WHERE f.competition_id=$1", [input.competitionId])).rows;
  let batch = 0;
  async function records(count: number, status: string, sameIdentity = false) {
    batch++;
    await query(`WITH new_users AS (
      INSERT INTO "user"(id,name,email) SELECT gen_random_uuid(), CASE WHEN $5 THEN 'same' ELSE n::text END,
        gen_random_uuid()::text||'@example.invalid' FROM generate_series(1,$4) n RETURNING id,name
    ) INSERT INTO registration(registration_no,competition_id,form_version_id,applicant_user_id,apply_mode,status,payload_json,applicant_snapshot_json,updated_at)
      SELECT 'EXP-'||substr(md5(random()::text),1,20),$1,$2,id,'individual',$3::registration_status,
        jsonb_build_object('selectedSubTrack',name),jsonb_build_object('name',name),
        '2026-01-01'::timestamptz + $6*interval '1 hour' + row_number() OVER ()*interval '1 millisecond' FROM new_users`,
      [input.competitionId,versionId,status,count,sameIdentity,batch]);
  }
  const filters = { competitionId: input.competitionId, allowedCompetitionIds: [input.competitionId] };
  await records(500, "submitted");
  assert.equal((await listApplicationsForExport(filters)).length,500);
  await records(1, "rejected");
  // A newer rejected identity suppresses its older final result, even across pages.
  assert.equal((await listApplicationsForExport(filters)).length,499);
  await records(501, "rejected");
  assert.equal((await listApplicationsForExport(filters)).length,0);
  await query("DELETE FROM registration WHERE competition_id=$1", [input.competitionId]);
  await records(501, "submitted");
  await assert.rejects(listApplicationsForExport(filters), /500/);
  await query("DELETE FROM registration WHERE competition_id=$1", [input.competitionId]);
  await records(10_001, "rejected", true);
  await assert.rejects(listApplicationsForExport(filters), /10000/);
  assert.deepEqual(await listApplicationsForExport({ ...filters, allowedCompetitionIds: [] }), []);
});

test("user commands retain their committed bounded snapshot after a concurrent grant", async t => {
  const admin = await fixture(), target = await fixture();
  const userId = target.applicantUserId!, grantedBy = admin.applicantUserId!;
  await query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES($1,'super_admin','global')", [grantedBy]);
  const db = getDb(), transact = db.transaction.bind(db);
  let interleave = true;
  t.mock.method(db, "transaction", async (work: Parameters<typeof db.transaction>[0], config: Parameters<typeof db.transaction>[1]) => {
    const result = await transact(work, config);
    if (interleave) {
      interleave = false;
      await query("INSERT INTO role_assignment(user_id,role,scope_type) SELECT $1,'analytics_viewer','global' FROM generate_series(1,1000)", [userId]);
    }
    return result;
  });
  const result = await updateAdminUser({ userId, grantedBy, status: "disabled", assignments: [{ role: "business_admin" }] });
  assert.equal(result.status, "disabled");
  assert.deepEqual(result.roleAssignments.map(item => item.role), ["business_admin"]);
  assert.equal((await getAdminUserById(userId))!.roleAssignments.length, 1001);
  await assert.rejects(updateAdminUser({ userId, grantedBy, status: "active" }), error => error instanceof ClubValidationError && error.status === 413);
  assert.equal((await query('SELECT status FROM "user" WHERE id=$1', [userId])).rows[0].status, "disabled");
  const reduced = await updateAdminUser({ userId, grantedBy, status: "active", assignments: [{ role: "student_user" }] });
  assert.equal(reduced.status, "active"); assert.equal(reduced.roleAssignments.length, 1);
});

test("user commands recheck authority after a lock wait and serialize the role set", async () => {
  const admin = await fixture(), target = await fixture();
  const userId = target.applicantUserId!, grantedBy = admin.applicantUserId!;
  await query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES($1,'super_admin','global')", [grantedBy]);
  const blocker = await testPool.connect();
  let pending: Promise<unknown> | undefined;
  try {
    await blocker.query("BEGIN");
    await blocker.query('SELECT id FROM "user" WHERE id=$1 FOR UPDATE', [grantedBy]);
    await blocker.query("UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1", [grantedBy]);
    pending = updateAdminUser({ userId, grantedBy, status: "disabled" }).then(() => null, error => error);
    await waitForDatabaseLock('%user%', 'transactionid');
    await blocker.query("COMMIT");
    assert.ok(await pending instanceof ClubForbiddenError);
    assert.equal((await query('SELECT status FROM "user" WHERE id=$1', [userId])).rows[0].status, "active");
  } finally { await blocker.query("ROLLBACK"); await pending; blocker.release(); }
});

test("club assignment commands preserve other grants, compare IDs and refresh current capabilities", async () => {
  const adminFixture = await fixture(), target = await fixture();
  const admin = { userId: adminFixture.applicantUserId!, role: "super_admin" as const, roles: ["super_admin" as const], scopedClubSlugs: [] };
  const clubSlug = clubsData[0].id;
  await query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES ($1,'super_admin','global')", [admin.userId]);
  await updateClubAdminAssignment(admin, target.applicantUserId!, { clubSlug, action: "grant", expectedAssignmentId: null });
  const grant = (await getAdminUserById(target.applicantUserId!))!.roleAssignments.find(item => item.scopeType === "club")!;
  assert.equal(grant.clubSlug, clubSlug);
  const session = (await resolveCurrentSessionUser(target.applicantUserId!))!;
  assert.deepEqual(session.scopedClubSlugs, [clubSlug]);
  assert.equal(getSessionCapabilities(session).canAccessClubManagement, true);
  assert.equal(getSessionCapabilities(session).canReadUserManagement, false);
  await replaceUserRoleAssignments({ userId: target.applicantUserId!, assignments: [{ role: "student_user" }], grantedBy: admin.userId });
  assert.equal((await getAdminUserById(target.applicantUserId!))!.roleAssignments.find(item => item.scopeType === "club")!.id, grant.id);
  await assert.rejects(updateClubAdminAssignment(admin, target.applicantUserId!, { clubSlug, action: "revoke", expectedAssignmentId: randomUUID() }), ClubStatusConflictError);
  await query("UPDATE role_assignment SET expires_at=now()-interval '1 second' WHERE id=$1", [grant.id]);
  assert.deepEqual((await resolveCurrentSessionUser(target.applicantUserId!))!.scopedClubSlugs, []);
  await updateClubAdminAssignment(admin, target.applicantUserId!, { clubSlug, action: "grant", expectedAssignmentId: null });
  const renewed = (await getAdminUserById(target.applicantUserId!))!.roleAssignments.find(item => item.scopeType === "club")!;
  assert.notEqual(renewed.id, grant.id);
  assert.ok((await query("SELECT revoked_at FROM role_assignment WHERE id=$1", [grant.id])).rows[0].revoked_at);
  await updateClubAdminAssignment(admin, target.applicantUserId!, { clubSlug, action: "revoke", expectedAssignmentId: renewed.id });
  assert.deepEqual((await resolveCurrentSessionUser(target.applicantUserId!))!.scopedClubSlugs, []);
  await query("UPDATE role_assignment SET role='business_admin' WHERE user_id=$1 AND scope_type='global'", [admin.userId]);
  await assert.rejects(updateClubAdminAssignment({ ...admin, role: "super_admin", roles: ["super_admin"] }, target.applicantUserId!, { clubSlug, action: "grant", expectedAssignmentId: null }), ClubForbiddenError);
});

async function officialAwardFixture() {
  process.env.OFFICIAL_AWARDS_ENCRYPTION_KEY = 'a'.repeat(64);
  const f = await fixture();
  await query("INSERT INTO role_assignment(user_id,role,scope_type,competition_id) VALUES($1,'business_admin','competition',$2)", [f.applicantUserId, f.competitionId]);
  const actor = (await resolveCurrentSessionUser(f.applicantUserId!))!;
  const input = awardImportInput.parse({ competitionId: f.competitionId, sourceKind: 'paste', sourceLabel: "合成来源 ' OR 1=1 --", rowLayout: 'member_per_row', text: "' OR 1=1 --\n'); DROP TABLE competition; --" });
  const persist = async (idempotencyKey = randomUUID(), text = input.text, operator = actor) => {
    const next = { ...input, text };
    return persistOfficialAwardImport({ actor: operator, input: next, idempotencyKey, sourceSha256: awardSourceHash(text!), requestSha256: awardSourceHash(JSON.stringify(next)), sourceBytes: Buffer.from(text!), importRows: await parseOfficialAwardImport(next) });
  };
  return { f, actor, input, persist };
}

test("editing a scoped or legacy account never promotes a limited grant to global business admin", async () => {
  const { f, actor } = await officialAwardFixture();
  const userId = f.applicantUserId!;
  const { updateAdminUser, getAdminUserById } = await import("@/server/repositories/user-repository");
  const edit = () => updateAdminUser({ userId, status: "disabled", assignments: [{ role: "business_admin" }, { role: "supervisor" }] });
  assert.equal((await getAdminUserById(userId))?.canReplaceRoles, false);
  await assert.rejects(edit(), /权限组/);
  await updateAdminUser({ userId, profile: { nickname: "仅资料" } });
  assert.deepEqual((await resolveCurrentSessionUser(userId))?.registrationGrants, actor.registrationGrants);
  await query("UPDATE role_assignment SET role='content_editor',scope_type='global',competition_id=null WHERE user_id=$1 AND role='business_admin'", [userId]);
  await assert.rejects(edit(), /权限组/);
  assert.equal(getSessionCapabilities((await resolveCurrentSessionUser(userId))!).canReadOfficialAwards, false);
});

test('official custom mappings reload exact encrypted fields and immutable versioned replay options', async () => {
  const { f, actor } = await officialAwardFixture();
  const input = awardImportInput.parse({ competitionId: f.competitionId, sourceKind: 'csv', sourceLabel: '合成自定义列', rowLayout: 'award_per_row',
    headerRow: 2, hasHeader: true, encoding: 'utf-8', delimiter: ',', columnMapping: [{ column: 1, field: 'official_name' }, { column: 0, field: 'student_no' }, { column: 2, field: 'award_year' }], defaults: { awardYear: 2026 }, conflictRules: { award_year: 'default' } });
  const bytes = Buffer.from('来源说明\r\n编号,获奖者,年份\r\n0000123456,合成学生,2025');
  const created = await persistOfficialAwardImport({ actor, input, sourceBytes: bytes, sourceSha256: awardSourceHash(bytes), requestSha256: awardSourceHash(JSON.stringify(input)), idempotencyKey: randomUUID(), importRows: await parseOfficialAwardImport(input, bytes) });
  const preview = await getOfficialAwardImportPreview(actor, created.batchId);
  assert.ok(preview.rows[0].fields.studentNoMasked?.includes('*'));
  assert.equal('studentNo' in preview.rows[0].fields, false);
  assert.ok(!JSON.stringify(preview).includes('0000123456'));
  const stored = (await query('SELECT parsed_json FROM official_award_import_row WHERE batch_id=$1', [created.batchId])).rows[0].parsed_json;
  const fields = JSON.parse(decryptAwardSource(stored.fieldsCiphertext));
  assert.equal(fields.studentNo, '0000123456'); assert.equal(fields.awardYear, 2026);
  const audit = (await query("SELECT changes_json FROM official_award_audit_log WHERE subject_id=$1 AND action='import.created'", [created.batchId])).rows[0].changes_json;
  const config = JSON.parse(decryptAwardSource(audit.parseConfigCiphertext));
  assert.equal(config.version, 1); assert.deepEqual(config.options.columnMapping, input.columnMapping);
  const replay = await parseOfficialAwardImport(awardImportInput.parse(config.options), bytes);
  assert.deepEqual(replay[0].fields, fields);
});

test('official award Drizzle columns, indexes, checks and FK shapes match the migrated database', async () => {
  const snapshot = generateDrizzleJson(awardSchema) as unknown as { tables: Record<string, { name: string; columns: Record<string, { type: string; notNull: boolean }>; foreignKeys: Record<string, { columnsFrom: string[]; tableTo: string; columnsTo: string[]; onDelete: string }>; checkConstraints: object; indexes: object; uniqueConstraints: object }> };
  assert.equal(Object.keys(snapshot.tables).length, 7);
  for (const table of Object.values(snapshot.tables)) {
    const actual = (await query("SELECT column_name,udt_name,is_nullable,character_maximum_length FROM information_schema.columns WHERE table_schema='public' AND table_name=$1", [table.name])).rows;
    assert.deepEqual(actual.map(c => c.column_name).sort(), Object.keys(table.columns).sort(), table.name);
    for (const column of actual) {
      const expected = table.columns[column.column_name];
      const type = ({ bpchar: `char(${column.character_maximum_length})`, varchar: `varchar(${column.character_maximum_length})`, int4: 'integer', timestamptz: 'timestamp with time zone' } as Record<string, string>)[column.udt_name] ?? column.udt_name;
      assert.equal(type, expected.type, `${table.name}.${column.column_name}`);
      assert.equal(column.is_nullable === 'NO', expected.notNull);
    }
    const constraints = (await query("SELECT contype,pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid=$1::regclass", [table.name])).rows;
    assert.equal(constraints.filter(c => c.contype === 'f').length, Object.keys(table.foreignKeys).length, table.name);
    for (const fk of Object.values(table.foreignKeys)) {
      const expected = `foreignkey(${fk.columnsFrom.join(',')})references${fk.tableTo}(${fk.columnsTo.join(',')})ondelete${fk.onDelete}`.replaceAll(' ', '').toLowerCase();
      assert.ok(constraints.some(c => c.definition.replace(/[\s"]/g,'').toLowerCase() === expected), `${table.name}: ${expected}`);
    }
    assert.equal(constraints.filter(c => c.contype === 'c').length, Object.keys(table.checkConstraints).length, table.name);
    const indexes = (await query("SELECT indexname FROM pg_indexes WHERE schemaname='public' AND tablename=$1", [table.name])).rows;
    assert.equal(indexes.length, Object.keys(table.indexes).length + Object.keys(table.uniqueConstraints).length + 1, table.name);
    for (const name of Object.keys(table.indexes)) assert.ok(indexes.some(i => i.indexname === name), name);
  }
});

test('official imports bind injected values, preserve raw encryption, commit audit and retry concurrent idempotency', async () => {
  const { f, actor, persist } = await officialAwardFixture();
  const beforeSources = await listOldOfficialAwardSources(new Date(Date.now() + 1000));
  const key = randomUUID();
  const results = await Promise.all([persist(key), persist(key)]);
  assert.equal(results[0].batchId, results[1].batchId);
  assert.equal(results.filter(r => r.created).length, 1);
  assert.equal((await listOldOfficialAwardSources(new Date(Date.now() + 1000))).length, beforeSources.length + 1);
  const batch = results[0].batchId;
  await assert.rejects(persist(key, 'different synthetic content'), { status: 409 });
  assert.equal((await listOldOfficialAwardSources(new Date(Date.now() + 1000))).length, beforeSources.length + 1);
  const preview = await getOfficialAwardImportPreview(actor, batch, 0, 1);
  assert.equal(preview.counts.total, 2); assert.equal(preview.rows.length, 1); assert.ok(preview.nextCursor);
  assert.equal(preview.rows[0].fields.officialName, "' OR 1=1 --");
  const secondPage = await getOfficialAwardImportPreview(actor, batch, preview.nextCursor!, 1);
  assert.equal(secondPage.rows[0].fields.officialName, "'); DROP TABLE competition; --");
  const raw = (await query('SELECT raw_ciphertext,parsed_json FROM official_award_import_row WHERE batch_id=$1 ORDER BY row_no', [batch])).rows;
  assert.equal(decryptAwardSource(raw[0].raw_ciphertext), "' OR 1=1 --");
  assert.equal((await query('SELECT count(*)::int AS n FROM official_award WHERE competition_id=$1', [f.competitionId])).rows[0].n, 0);
  assert.equal((await query('SELECT count(*)::int AS n FROM official_award_audit_log WHERE subject_id=$1', [batch])).rows[0].n, 1);
  const duplicate = await persist();
  assert.notEqual(duplicate.batchId, batch);
  assert.ok((await getOfficialAwardImportPreview(actor, duplicate.batchId)).duplicateBatchIds.includes(batch));
  const otherId = randomUUID();
  await query('INSERT INTO "user"(id,name,email) VALUES($1,$2,$3)', [otherId, '合成管理员乙', `${otherId}@example.invalid`]);
  await query("INSERT INTO role_assignment(user_id,role,scope_type,competition_id) VALUES($1,'competition_admin','competition',$2)", [otherId, f.competitionId]);
  const other = (await resolveCurrentSessionUser(otherId))!;
  assert.notEqual((await persist(key, undefined, other)).batchId, batch);
  const keys = await listOldOfficialAwardSources(new Date(Date.now() + 1000));
  const referenced = (await query('SELECT source_file_key FROM official_award_import_batch WHERE competition_id=$1', [f.competitionId])).rows;
  for (const row of referenced) assert.ok(keys.includes(row.source_file_key));
});

test('official import audit failure rolls back batch/rows and compensates source; read audit fails closed', async () => {
  const { persist, actor, f } = await officialAwardFixture();
  const beforeKeys = await listOldOfficialAwardSources(new Date(Date.now() + 1000));
  await query("CREATE FUNCTION award_test_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$");
  try {
    await query('CREATE TRIGGER award_test_failure BEFORE INSERT ON official_award_audit_log FOR EACH ROW EXECUTE FUNCTION award_test_failure()');
    await assert.rejects(persist());
    assert.equal((await query('SELECT count(*)::int AS n FROM official_award_import_batch WHERE competition_id=$1', [f.competitionId])).rows[0].n, 0);
    assert.deepEqual((await listOldOfficialAwardSources(new Date(Date.now() + 1000))).sort(), beforeKeys.sort());
    await query('DROP TRIGGER award_test_failure ON official_award_audit_log');
    const { batchId } = await persist();
    await query('CREATE TRIGGER award_test_failure BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION award_test_failure()');
    await assert.rejects(getOfficialAwardImportPreview(actor, batchId));
    await query('DROP TRIGGER award_test_failure ON event_log');
    assert.equal((await getOfficialAwardImportPreview(actor, batchId)).counts.total, 2);
  } finally {
    await query('DROP TRIGGER IF EXISTS award_test_failure ON official_award_audit_log');
    await query('DROP TRIGGER IF EXISTS award_test_failure ON event_log');
    await query('DROP FUNCTION award_test_failure()');
  }
});

test('official import rechecks stale grants and disabled accounts before write', async () => {
  const { persist, f } = await officialAwardFixture();
  await query('UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1', [f.applicantUserId]);
  await assert.rejects(persist(), { status: 403 });
  await query('UPDATE role_assignment SET revoked_at=NULL WHERE user_id=$1', [f.applicantUserId]);
  await query("UPDATE \"user\" SET status='disabled' WHERE id=$1", [f.applicantUserId]);
  await assert.rejects(persist(), { status: 403 });
});

test('official facts keep team/member/advisor counts, composite scope, unique numbers and registration revision history', async () => {
  const { f, actor, persist } = await officialAwardFixture();
  const original = await submitApplicationService(f, { id: f.applicantUserId });
  const registration = (await query('SELECT * FROM registration WHERE registration_no=$1', [original.id])).rows[0];
  const revision = (await query('SELECT * FROM registration_revision WHERE registration_id=$1 AND revision_no=1', [registration.id])).rows[0];
  const batchId = (await persist()).batchId;
  const other = await officialAwardFixture();
  const otherBatchId = (await other.persist()).batchId;
  await assert.rejects(query("INSERT INTO official_award(competition_id,origin_batch_id,award_kind) VALUES($1,$2,'team')", [f.competitionId, otherBatchId]), { code: '23503' });
  const awardId = (await query("INSERT INTO official_award(competition_id,origin_batch_id,award_kind,external_award_no,award_year) VALUES($1,$2,'team','SYNTHETIC-001',2026) RETURNING id", [f.competitionId, batchId])).rows[0].id;
  await assert.rejects(query("INSERT INTO official_award(competition_id,origin_batch_id,award_kind,external_award_no) VALUES($1,$2,'team','SYNTHETIC-001')", [f.competitionId, batchId]), { code: '23505' });
  await assert.rejects(query("UPDATE official_award_import_row SET award_id=$1 WHERE batch_id=$2", [awardId, otherBatchId]), { code: '23503' });
  for (const position of [0, 1]) {
    await query("INSERT INTO official_award_member(award_id,sort_order,official_name,display_name,snapshot_source,source_registration_id,source_revision_no,source_member_kind,source_member_position) VALUES($1,$2,'同名学生','同名学生','registration',$3,1,'team_member',$2)", [awardId, position, registration.id]);
    await query("INSERT INTO official_award_advisor(award_id,sort_order,display_name,snapshot_source,source_registration_id,source_revision_no) VALUES($1,$2,'合成老师','registration',$3,1)", [awardId, position, registration.id]);
  }
  assert.equal((await query('SELECT count(*)::int AS n FROM official_award WHERE competition_id=$1', [f.competitionId])).rows[0].n, 1);
  assert.equal((await query('SELECT count(*)::int AS n FROM official_award_member WHERE award_id=$1 AND person_id IS NULL', [awardId])).rows[0].n, 2);
  assert.equal((await query('SELECT count(*)::int AS n FROM official_award_advisor WHERE award_id=$1', [awardId])).rows[0].n, 2);
  await assert.rejects(query("UPDATE official_award_member SET identity_state='verified' WHERE award_id=$1", [awardId]), { code: '23514' });
  await query('DELETE FROM registration_team_member WHERE registration_id=$1', [registration.id]);
  await query("INSERT INTO registration_team_member(registration_id,name,sort_order) VALUES($1,'重建成员',0)", [registration.id]);
  assert.deepEqual((await query('SELECT * FROM registration_revision WHERE id=$1', [revision.id])).rows[0], revision);
  await assert.rejects(query('DELETE FROM registration WHERE id=$1', [registration.id]), (e: unknown) => ['23503', '23001'].includes((e as { code: string }).code));
  await assert.rejects(query('DELETE FROM competition WHERE id=$1', [f.competitionId]), (e: unknown) => ['23503', '23001'].includes((e as { code: string }).code));
  await assert.rejects(query("UPDATE official_award_import_row SET raw_ciphertext='tampered' WHERE batch_id=$1", [batchId]), { code: '23514' });
  await assert.rejects(query("UPDATE official_award_audit_log SET action='tampered' WHERE subject_id=$1", [batchId]), { code: '23514' });
  await assert.rejects(query('DELETE FROM official_award_audit_log WHERE subject_id=$1', [batchId]), { code: '23514' });
  assert.equal((await getOfficialAwardImportPreview(actor, batchId)).counts.confirmed, 0);
  // An application rollback does not remove expanded tables or their official source history.
  assert.equal((await query('SELECT count(*)::int AS n FROM official_award WHERE id=$1', [awardId])).rows[0].n, 1);
});

async function awardResolutionFixture(drafts: Record<string, unknown>[] = [{ officialName: '账号姓名', awardKind: 'individual', levelRaw: '二等奖', subTrack: 'A' }], rowLayout = 'award_per_row', applicationOverrides: Partial<SubmitApplicationInput> = {}) {
  const base = await officialAwardFixture();
  Object.assign(base.f, applicationOverrides);
  const application = await submitApplicationService(base.f, { id: base.f.applicantUserId });
  const registration = (await query('SELECT * FROM registration WHERE registration_no=$1', [application.id])).rows[0];
  const input = awardImportInput.parse({ competitionId: base.f.competitionId, sourceKind: 'manual', sourceLabel: '合成官方名单', rowLayout, rows: drafts });
  const bytes = Buffer.from(JSON.stringify(input));
  const created = await persistOfficialAwardImport({ actor: base.actor, input, idempotencyKey: randomUUID(), sourceSha256: awardSourceHash(bytes), requestSha256: awardSourceHash(bytes), sourceBytes: bytes, importRows: await parseOfficialAwardImport(input) });
  const preview = await getOfficialAwardImportPreview(base.actor, created.batchId);
  const pointer = { registrationId: registration.id, revisionNo: 1, memberKind: 'applicant', memberPosition: 0 };
  const ready = async () => {
    for (const row of preview.rows) await patchOfficialAwardRow(base.actor, created.batchId, row.rowId, { expectedVersion: 1, decision: 'manual', advisors: [], note: '逐个人工核验官方获奖者，明确无老师' });
    const next = await getOfficialAwardImportPreview(base.actor, created.batchId);
    return { expectedBatchVersion: next.version, selectedRowIds: preview.rows.map(row => row.rowId), grouping: preview.rows.map(row => ({ kind: row.fields.awardKind ?? 'individual', rowIds: [row.rowId], levelRaw: row.fields.levelRaw ?? null })) };
  };
  return { ...base, batchId: created.batchId, preview, registration, pointer, ready, application };
}

test('official resolution restores a custom-mapped CSV after refresh and matches the full student number', async () => {
  const f = await awardResolutionFixture();
  const input = awardImportInput.parse({ competitionId: f.f.competitionId, sourceKind: 'csv', sourceLabel: '合成自定义学号列', rowLayout: 'award_per_row', hasHeader: false,
    columnMapping: [{ column: 0, field: 'student_no' }, { column: 1, field: 'official_name' }], defaults: { awardKind: 'individual', levelRaw: '二等奖', subTrack: 'A' } });
  const bytes = Buffer.from(`${f.f.studentId},账号姓名`);
  const created = await persistOfficialAwardImport({ actor: f.actor, input, sourceBytes: bytes, sourceSha256: awardSourceHash(bytes), requestSha256: awardSourceHash(JSON.stringify(input)), idempotencyKey: randomUUID(), importRows: await parseOfficialAwardImport(input, bytes) });
  const preview = await getOfficialAwardImportPreview(f.actor, created.batchId);
  assert.ok(preview.rows[0].fields.studentNoMasked?.includes('*'));
  const candidates = await getOfficialAwardCandidates(f.actor, created.batchId, preview.rows[0].rowId, {});
  assert.equal(candidates.candidates.length, 1); assert.deepEqual(candidates.candidates[0].conflicts, []);
  assert.equal(candidates.candidates[0].registrationId, f.pointer.registrationId);
  await assert.rejects(patchOfficialAwardRow(f.actor, created.batchId, preview.rows[0].rowId, { expectedVersion: 1, decision: 'manual', fields: preview.rows[0].fields, advisors: [], note: '预览掩码不是输入' }));
  const ready = await patchOfficialAwardRow(f.actor, created.batchId, preview.rows[0].rowId, { expectedVersion: 1, decision: 'choose_candidate', candidate: f.pointer, advisors: [], note: '刷新后核对完整学号' });
  assert.equal(ready.rowStatus, 'ready');
});

test('official resolution: name-only is a suggestion, homonyms are ambiguous, student clues conflict and teachers/leader are excluded', async () => {
  const f = await awardResolutionFixture();
  const rowId = f.preview.rows[0].rowId;
  const first = await getOfficialAwardCandidates(f.actor, f.batchId, rowId, {});
  assert.equal(first.rowStatus, 'suggested'); assert.equal(first.candidates.length, 1); assert.equal(first.advisorCandidates.length, 0);
  assert.ok(!JSON.stringify(first).includes('202600001'));
  assert.equal((await getOfficialAwardImportPreview(f.actor, f.batchId)).rows[0].rowStatus, 'pending');
  const input = await fixture(); input.competitionId = f.f.competitionId; input.studentId = '202699999';
  await query("UPDATE \"user\" SET student_no='202699999' WHERE id=$1", [input.applicantUserId]);
  await submitApplicationService(input, { id: input.applicantUserId });
  assert.equal((await getOfficialAwardCandidates(f.actor, f.batchId, rowId, {})).rowStatus, 'ambiguous');
  const explicit = await getOfficialAwardCandidates(f.actor, f.batchId, rowId, { registrationId: f.registration.id });
  assert.deepEqual(explicit.candidates.map(c => c.memberPosition), [0, 1]);
  assert.ok(!explicit.candidates.some(c => c.name === '指导老师'));
  await assert.rejects(patchOfficialAwardRow(f.actor, f.batchId, rowId, { expectedVersion: 1, decision: 'choose_candidate', candidate: { ...f.pointer, memberKind: 'team_member', memberPosition: 0 }, advisors: [], note: '不能把队长当成第二个人' }), { code: 'INVALID_CANDIDATE' });
  const conflict = await awardResolutionFixture([{ officialName: '队员', studentNo: '202600001', awardKind: 'individual', levelRaw: '二等奖' }]);
  const candidates = await getOfficialAwardCandidates(conflict.actor, conflict.batchId, conflict.preview.rows[0].rowId, {});
  assert.equal(candidates.rowStatus, 'conflict');
  await assert.rejects(patchOfficialAwardRow(conflict.actor, conflict.batchId, conflict.preview.rows[0].rowId, { expectedVersion: 1, decision: 'choose_candidate', candidate: conflict.pointer, advisors: [], note: '冲突不能直接采用' }), { code: 'CANDIDATE_CONFLICT' });
});

test('official resolution: selected student does not imply whole team; teachers require selection; snapshots have per-field provenance', async () => {
  const f = await awardResolutionFixture([{ awardKind: 'team', levelRaw: '金奖', subTrack: 'A', recipients: [{ officialName: '账号姓名', college: '官方学院' }] }], 'award_per_row', { advisors: [{ name: '同名老师', college: '甲学院', major: '甲专业', phone: '13800000003', email: 'same-teacher-a@example.invalid' }, { name: '同名老师', college: '乙学院', major: '乙专业', phone: '13800000004', email: 'same-teacher-b@example.invalid' }] });
  const rowId = f.preview.rows[0].rowId;
  await patchOfficialAwardRow(f.actor, f.batchId, rowId, { expectedVersion: 1, decision: 'resolve', recipients: [{ recipientIndex: 0, decision: 'choose_candidate', candidate: f.pointer, verification: { method: 'account', reason: '逐个核对受信申请人账号' } }], advisors: [], note: '只确认官方明确的一名学生' });
  const candidates = await getOfficialAwardCandidates(f.actor, f.batchId, rowId, { registrationId: f.registration.id });
  assert.equal(candidates.advisorCandidates.length, 2);
  await patchOfficialAwardRow(f.actor, f.batchId, rowId, { expectedVersion: 2, decision: 'resolve', recipients: [{ recipientIndex: 0, decision: 'choose_candidate', candidate: f.pointer, verification: { method: 'account', reason: '核实账号' } }], advisors: [{ decision: 'choose_candidate', candidate: { ...f.pointer, memberPosition: 0 } }, { decision: 'choose_candidate', candidate: { ...f.pointer, memberPosition: 1 } }, { decision: 'manual', displayName: '官方老师乙' }], note: '显式选定两位同名老师和一位额外老师' });
  // Rebuilding current team rows does not break the immutable revision pointer.
  await query('DELETE FROM registration_team_member WHERE registration_id=$1', [f.registration.id]);
  await query("INSERT INTO registration_team_member(registration_id,name) VALUES($1,'现时重建行')", [f.registration.id]);
  const preview = await getOfficialAwardImportPreview(f.actor, f.batchId);
  const committed = await commitOfficialAwards(f.actor, f.batchId, randomUUID(), { expectedBatchVersion: preview.version, selectedRowIds: [rowId], grouping: [{ kind: 'team', rowIds: [rowId], levelRaw: '金奖' }] });
  const awardId = committed.createdAwardIds[0];
  const stored = (await query('SELECT * FROM official_award_member WHERE award_id=$1', [awardId])).rows;
  assert.equal(stored.length, 1); assert.equal(stored[0].identity_state, 'verified'); assert.ok(stored[0].person_id);
  assert.equal(stored[0].source_registration_id, f.registration.id); assert.equal(stored[0].source_revision_no, 1);
  assert.deepEqual(stored[0].snapshot_sources_json, { school: 'unknown', college: 'official', major: 'registration', grade: 'registration' });
  assert.equal((await query('SELECT count(*)::int n FROM official_award_advisor WHERE award_id=$1', [awardId])).rows[0].n, 3);
  assert.equal((await query('SELECT level_code FROM official_award WHERE id=$1', [awardId])).rows[0].level_code, 'unclassified');
  assert.equal(decryptAwardSource(stored[0].student_no_ciphertext), '202600001');
});

test('official resolution maps student originals explicitly after deleting, reordering and correcting homonyms', async () => {
  for (const scenario of ['delete-first', 'reverse', 'homonyms']) {
    const originals = [{ officialName: scenario === 'homonyms' ? '同名' : '张甲', college: '甲学院' }, { officialName: scenario === 'homonyms' ? '同名' : '李乙', college: '乙学院' }];
    const order = scenario === 'delete-first' ? [1] : [1, 0];
    const recipients = order.map((index, position) => ({ ...originals[index], officialName: `核对后${position}`, major: '人工专业' }));
    const f = await awardResolutionFixture([{ awardKind: 'team', levelRaw: '二等奖', recipients: originals }]);
    const rowId = f.preview.rows[0].rowId;
    const patch = { expectedVersion: 1, decision: 'resolve', fields: { recipients }, recipients: order.map((_, recipientIndex) => ({ recipientIndex, decision: 'manual' })), advisors: [], note: '逐个核对原始条目，不能按位置或同名猜测' };
    await assert.rejects(patchOfficialAwardRow(f.actor, f.batchId, rowId, patch), { code: 'RECIPIENT_SOURCE_REQUIRED' });
    await assert.rejects(patchOfficialAwardRow(f.actor, f.batchId, rowId, { ...patch, recipients: order.map((_, recipientIndex) => ({ recipientIndex, sourceRecipientIndex: 99, decision: 'manual' })) }), { code: 'INVALID_RECIPIENT_SOURCE' });
    if (order.length > 1) await assert.rejects(patchOfficialAwardRow(f.actor, f.batchId, rowId, { ...patch, recipients: order.map((_, recipientIndex) => ({ recipientIndex, sourceRecipientIndex: 0, decision: 'manual' })) }), { code: 'INVALID_RECIPIENT_SOURCE' });
    const ready = await patchOfficialAwardRow(f.actor, f.batchId, rowId, { ...patch, recipients: order.map((sourceRecipientIndex, recipientIndex) => ({ recipientIndex, sourceRecipientIndex, decision: 'manual' })) });
    const restored = await getOfficialAwardCandidates(f.actor, f.batchId, rowId, { recipientIndex: 0 });
    assert.equal(restored.sourceRecipientIndex, 1); assert.equal(restored.official?.college, '乙学院'); assert.equal(restored.corrected.officialName, '核对后0');
    const { createdAwardIds: [awardId] } = await commitOfficialAwards(f.actor, f.batchId, randomUUID(), { expectedBatchVersion: ready.batchVersion, selectedRowIds: [rowId], grouping: [{ kind: 'team', rowIds: [rowId], levelRaw: '二等奖' }] });
    const stored = (await query('SELECT * FROM official_award_member WHERE award_id=$1 ORDER BY sort_order', [awardId])).rows;
    assert.deepEqual(stored.map(v => v.official_name), order.map(index => originals[index].officialName));
    assert.deepEqual(stored.map(v => v.college_snapshot), order.map(index => originals[index].college));
    for (const member of stored) assert.deepEqual(member.snapshot_sources_json, { school: 'unknown', college: 'official', major: 'manual', grade: 'unknown' });
  }
});

test('official resolution reloads masked choices, preserves corrected numbers by original index and isolates new recipients', async () => {
  const originals = [{ officialName: "同名", studentNo: "10000001" }, { officialName: "同名", studentNo: "20000002" }];
  const f = await awardResolutionFixture([{ awardKind: "team", recipients: originals, levelRaw: "金奖" }]);
  const rowId = f.preview.rows[0].rowId;
  const save = (expectedVersion: number, order: (number | null)[], numbers: (string | undefined)[]) =>
    patchOfficialAwardRow(f.actor, f.batchId, rowId, {
      decision: "resolve", note: "仅审计可见的核对原因", expectedVersion,
      recipients: order.map((sourceRecipientIndex, recipientIndex) => ({ decision: "manual", recipientIndex, sourceRecipientIndex })),
      fields: { recipients: order.map((_, i) => ({ officialName: "同名", studentNo: numbers[i] })) },
      advisors: [{ decision: "manual", displayName: "合成导师" }],
    });
  await save(1, [1, 0], ["30000003"]);
  await save(2, [0, null, 1], []);
  const row = (await getOfficialAwardImportPreview(f.actor, f.batchId)).rows[0];
  assert.deepEqual(row.originalFields.recipients?.map(v => v.studentNoMasked), ["10****01", "20****02"]);
  assert.deepEqual(row.fields.recipients?.map(v => v.studentNoMasked), ["10****01", undefined, "30****03"]);
  assert.deepEqual(row.recipientSelections.map(v => v.sourceRecipientIndex), [0, null, 1]);
  assert.deepEqual(row.advisorSelections, [{ decision: "manual", displayName: "合成导师" }]);
  assert.doesNotMatch(JSON.stringify(row), /10000001|20000002|30000003|核对原因|Ciphertext/);
  await save(3, [1], [""]);
  await save(4, [1], []);
  assert.equal((await getOfficialAwardImportPreview(f.actor, f.batchId)).rows[0].fields.recipients?.[0].studentNoMasked, undefined);
});

test('official resolution never borrows a student original for a new manual recipient', async () => {
  const f = await awardResolutionFixture([{ officialName: '原始学生', college: '共同学院', awardKind: 'individual', levelRaw: '二等奖' }]);
  const rowId = f.preview.rows[0].rowId;
  const ready = await patchOfficialAwardRow(f.actor, f.batchId, rowId, { expectedVersion: 1, decision: 'manual', sourceRecipientIndex: null, fields: { officialName: '新增学生' }, advisors: [], note: '新增人工学生，无原始条目' });
  assert.equal((await getOfficialAwardCandidates(f.actor, f.batchId, rowId, {})).official, null);
  const { createdAwardIds: [awardId] } = await commitOfficialAwards(f.actor, f.batchId, randomUUID(), { expectedBatchVersion: ready.batchVersion, selectedRowIds: [rowId], grouping: [{ kind: 'individual', rowIds: [rowId], levelRaw: '二等奖' }] });
  const stored = (await query('SELECT * FROM official_award_member WHERE award_id=$1', [awardId])).rows[0];
  assert.equal(stored.official_name, '新增学生'); assert.equal(stored.snapshot_sources_json.college, 'manual');
});

test('official resolution maps advisor originals independently of decision order for manual and registration choices', async () => {
  for (const decision of ['manual', 'choose_candidate'] as const) for (const order of [[1], [1, 0]]) {
    const f = await awardResolutionFixture([{ officialName: '账号姓名', awardKind: 'individual', levelRaw: '二等奖', advisorNames: ['王老师原文', '李老师原文'] }], 'award_per_row', { advisors: [{ name: '同名老师', college: '甲学院', major: '甲专业', phone: '13800000003', email: 'teacher-a@example.invalid' }, { name: '同名老师', college: '乙学院', major: '乙专业', phone: '13800000004', email: 'teacher-b@example.invalid' }] });
    const rowId = f.preview.rows[0].rowId;
    const teachers = order.map(index => decision === 'manual' ? { decision, sourceAdvisorIndex: index, displayName: '同名老师', college: index ? '乙学院' : '甲学院' } : { decision, sourceAdvisorIndex: index, candidate: { ...f.pointer, memberPosition: index } });
    const patch = { expectedVersion: 1, decision: 'choose_candidate', candidate: f.pointer, advisors: teachers, note: '逐个指定老师原文，仅确认第二位或反序' };
    await assert.rejects(patchOfficialAwardRow(f.actor, f.batchId, rowId, { ...patch, advisors: teachers.map(t => ({ ...t, sourceAdvisorIndex: 19 })) }), { code: 'INVALID_ADVISOR_SOURCE' });
    if (teachers.length > 1) await assert.rejects(patchOfficialAwardRow(f.actor, f.batchId, rowId, { ...patch, advisors: teachers.map(t => ({ ...t, sourceAdvisorIndex: 1 })) }), { code: 'INVALID_ADVISOR_SOURCE' });
    const ready = await patchOfficialAwardRow(f.actor, f.batchId, rowId, patch);
    assert.deepEqual((await getOfficialAwardCandidates(f.actor, f.batchId, rowId, {})).advisorSelections.map(t => t.sourceAdvisorIndex), order);
    const { createdAwardIds: [awardId] } = await commitOfficialAwards(f.actor, f.batchId, randomUUID(), { expectedBatchVersion: ready.batchVersion, selectedRowIds: [rowId], grouping: [{ kind: 'individual', rowIds: [rowId], levelRaw: '二等奖' }] });
    const stored = (await query('SELECT * FROM official_award_advisor WHERE award_id=$1 ORDER BY sort_order', [awardId])).rows;
    assert.deepEqual(stored.map(t => t.official_name), order.map(index => index ? '李老师原文' : '王老师原文'));
    assert.deepEqual(stored.map(t => t.college_snapshot), order.map(index => index ? '乙学院' : '甲学院'));
  }
  const f = await awardResolutionFixture([{ officialName: '账号姓名', awardKind: 'individual', levelRaw: '二等奖', advisorNames: ['不能冒领的原文'] }]);
  const rowId = f.preview.rows[0].rowId;
  await patchOfficialAwardRow(f.actor, f.batchId, rowId, { expectedVersion: 1, decision: 'manual', advisors: [{ decision: 'manual', displayName: '新增老师' }], note: '无来源索引不继承官方原文' });
  const { createdAwardIds: [awardId] } = await commitOfficialAwards(f.actor, f.batchId, randomUUID(), { expectedBatchVersion: 2, selectedRowIds: [rowId], grouping: [{ kind: 'individual', rowIds: [rowId], levelRaw: '二等奖' }] });
  assert.equal((await query('SELECT official_name FROM official_award_advisor WHERE award_id=$1', [awardId])).rows[0].official_name, null);
});

test('official resolution: missing fields, unregistered people and homonyms stay unverified; explicit school/student evidence uses HMAC', async () => {
  const f = await awardResolutionFixture([{ awardKind: 'team', levelRaw: '二等奖', recipients: [{ officialName: '同名' }, { officialName: '同名' }, { officialName: '未注册学生', studentNo: '000099', school: '合成学校' }] }]);
  const rowId = f.preview.rows[0].rowId;
  assert.equal((await getOfficialAwardCandidates(f.actor, f.batchId, rowId, {})).rowStatus, 'unmatched');
  await patchOfficialAwardRow(f.actor, f.batchId, rowId, { expectedVersion: 1, decision: 'resolve', recipients: [{ recipientIndex: 0, decision: 'manual' }, { recipientIndex: 1, decision: 'manual' }, { recipientIndex: 2, decision: 'manual', verification: { method: 'student_no', schoolCode: 'SYNTHETIC-SCHOOL', reason: '根据受控材料核验学号' } }], advisors: [], note: '两位同名者不合并，未知资料保留空值' });
  const result = await commitOfficialAwards(f.actor, f.batchId, randomUUID(), { expectedBatchVersion: 2, selectedRowIds: [rowId], grouping: [{ kind: 'team', rowIds: [rowId], levelRaw: '二等奖' }] });
  const students = (await query('SELECT * FROM official_award_member WHERE award_id=$1 ORDER BY sort_order', [result.createdAwardIds[0]])).rows;
  assert.deepEqual(students.map(v => v.identity_state), ['unverified', 'unverified', 'verified']);
  assert.equal(students[0].college_snapshot, null); assert.equal(students[0].person_id, null); assert.equal(students[1].person_id, null);
  const person = (await query('SELECT * FROM official_award_person WHERE id=$1', [students[2].person_id])).rows[0];
  assert.equal(person.user_id, null); assert.equal(person.student_no_hmac.length, 64); assert.ok(!JSON.stringify(person).includes('000099'));
  assert.ok(!(await query('SELECT parsed_json FROM official_award_import_row WHERE id=$1', [rowId])).rows[0].parsed_json.fields.recipients[2].studentNoMasked.includes('000099'));
});

test('official resolution: changed revision returns 409; historical status/revision must be explicit with a reason', async () => {
  const f = await awardResolutionFixture(); const rowId = f.preview.rows[0].rowId;
  await patchOfficialAwardRow(f.actor, f.batchId, rowId, { expectedVersion: 1, decision: 'choose_candidate', candidate: f.pointer, advisors: [], note: '核对当前修订' });
  await reviewApplicationService(reviewInput(f.f, f.application.id, 'reject'));
  await updateApplicationService(f.application.id, { ...f.f, statement: '第二版' }, { id: f.f.applicantUserId });
  const commit = { expectedBatchVersion: 2, selectedRowIds: [rowId], grouping: [{ kind: 'individual', rowIds: [rowId], levelRaw: '二等奖' }] };
  await assert.rejects(commitOfficialAwards(f.actor, f.batchId, randomUUID(), commit), { code: 'REGISTRATION_REVISION_CONFLICT' });
  await assert.rejects(patchOfficialAwardRow(f.actor, f.batchId, rowId, { expectedVersion: 2, decision: 'choose_candidate', candidate: { ...f.pointer, historical: true }, advisors: [], note: '缺历史原因' }));
  await patchOfficialAwardRow(f.actor, f.batchId, rowId, { expectedVersion: 2, decision: 'choose_candidate', candidate: { ...f.pointer, historical: true, historyReason: '官方名单依据第一版报名' }, advisors: [], note: '冻结第一版，不使用今天的资料' });
  const result = await commitOfficialAwards(f.actor, f.batchId, randomUUID(), { ...commit, expectedBatchVersion: 3 });
  assert.equal((await query('SELECT source_revision_no FROM official_award_member WHERE award_id=$1', [result.createdAwardIds[0]])).rows[0].source_revision_no, 1);
});

test('official resolution: cross competition/track, revoked/expired and forged roles cannot read or write', async () => {
  const f = await awardResolutionFixture(), other = await awardResolutionFixture(); const rowId = f.preview.rows[0].rowId;
  await assert.rejects(getOfficialAwardCandidates(other.actor, f.batchId, rowId, {}), { status: 403 });
  await assert.rejects(getOfficialAwardCandidates(f.actor, f.batchId, rowId, { registrationId: other.registration.id }), { status: 403 });
  await assert.rejects(patchOfficialAwardRow(f.actor, f.batchId, rowId, { expectedVersion: 1, decision: 'choose_candidate', candidate: f.pointer, fields: { subTrack: 'B' }, advisors: [], note: '赛道不一致' }), { code: 'SUB_TRACK_CONFLICT' });
  const body = await f.ready();
  for (const sqlText of ["UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1", "UPDATE role_assignment SET revoked_at=NULL,expires_at=now()-interval '1 minute' WHERE user_id=$1", "UPDATE role_assignment SET expires_at=NULL,role='analytics_viewer' WHERE user_id=$1"]) {
    await query(sqlText, [f.f.applicantUserId]);
    await assert.rejects(commitOfficialAwards(f.actor, f.batchId, randomUUID(), body), { status: 403 });
    await assert.rejects(getOfficialAwardCandidates(f.actor, f.batchId, rowId, {}), { status: 403 });
  }
});

test('official resolution: row CAS, concurrent confirmation, idempotent replay and payload conflict preserve exactly one fact', async () => {
  const f = await awardResolutionFixture(); const rowId = f.preview.rows[0].rowId;
  const colleague = await fixture();
  await query("INSERT INTO role_assignment(user_id,role,scope_type,competition_id) VALUES($1,'competition_admin','competition',$2)", [colleague.applicantUserId, f.f.competitionId]);
  const otherActor = (await resolveCurrentSessionUser(colleague.applicantUserId!))!;
  const writes = await Promise.allSettled([f.actor, otherActor].map(actor => patchOfficialAwardRow(actor, f.batchId, rowId, { expectedVersion: 1, decision: 'manual', advisors: [], note: '两位管理员并发人工核验' })));
  assert.equal(writes.filter(v => v.status === 'fulfilled').length, 1);
  const body = { expectedBatchVersion: 2, selectedRowIds: [rowId], grouping: [{ kind: 'individual', rowIds: [rowId], levelRaw: '二等奖' }] };
  const key = randomUUID();
  const contenders = [f.actor, otherActor];
  const race = await Promise.allSettled(contenders.map(actor => commitOfficialAwards(actor, f.batchId, key, body)));
  assert.equal(race.filter(v => v.status === 'fulfilled').length, 1);
  const winner = contenders[race.findIndex(v => v.status === 'fulfilled')];
  const results = await Promise.all([commitOfficialAwards(winner, f.batchId, key, body), commitOfficialAwards(winner, f.batchId, key, body)]);
  assert.deepEqual(results[0], results[1]);
  assert.equal((await query('SELECT count(*)::int n FROM official_award WHERE origin_batch_id=$1', [f.batchId])).rows[0].n, 1);
  await assert.rejects(commitOfficialAwards(winner, f.batchId, key, { ...body, expectedBatchVersion: 3 }), { code: 'IDEMPOTENCY_CONFLICT' });
  await assert.rejects(commitOfficialAwards(f.actor, f.batchId, randomUUID(), body), { code: 'BATCH_VERSION_CONFLICT' });
});

test('official resolution: partial batches and complete member groups; no implicit grouping or duplicate official numbers', async () => {
  const f = await awardResolutionFixture([{ officialName: '甲', levelRaw: '二等奖', awardKind: 'team', groupKey: 'G' }, { officialName: '乙', levelRaw: '二等奖', awardKind: 'team', groupKey: 'G' }, { officialName: '丙', levelRaw: '二等奖', awardKind: 'individual', groupKey: 'H' }], 'member_per_row');
  await f.ready();
  const ids = f.preview.rows.map(r => r.rowId);
  await assert.rejects(commitOfficialAwards(f.actor, f.batchId, randomUUID(), { expectedBatchVersion: 4, selectedRowIds: [ids[0]], grouping: [{ kind: 'team', rowIds: [ids[0]], levelRaw: '二等奖' }] }), { code: 'INCOMPLETE_GROUP' });
  const committed = await commitOfficialAwards(f.actor, f.batchId, randomUUID(), { expectedBatchVersion: 4, selectedRowIds: ids.slice(0, 2), grouping: [{ kind: 'team', rowIds: ids.slice(0, 2), levelRaw: '二等奖' }] });
  assert.equal(committed.createdAwardIds.length, 1); assert.equal(committed.remainingUnresolved, 1);
  assert.equal((await getOfficialAwardImportPreview(f.actor, f.batchId)).status, 'partially_confirmed');
  await commitOfficialAwards(f.actor, f.batchId, randomUUID(), { expectedBatchVersion: 5, selectedRowIds: [ids[2]], grouping: [{ kind: 'individual', rowIds: [ids[2]], levelRaw: '二等奖' }] });
  const duplicate = await awardResolutionFixture([{ officialName: '甲', levelRaw: '二等奖', awardKind: 'individual', externalAwardNo: 'OFFICIAL-1' }, { officialName: '乙', levelRaw: '二等奖', awardKind: 'individual', externalAwardNo: 'OFFICIAL-1' }]);
  const body = await duplicate.ready();
  await assert.rejects(commitOfficialAwards(duplicate.actor, duplicate.batchId, randomUUID(), body), { status: 409 });
  assert.equal((await query('SELECT count(*)::int n FROM official_award WHERE origin_batch_id=$1', [duplicate.batchId])).rows[0].n, 0);
  assert.equal((await getOfficialAwardImportPreview(duplicate.actor, duplicate.batchId)).counts.ready, 2);
});

test('official resolution: injected member/advisor/audit failures roll back awards, links, identities and batch versions', async () => {
  const f = await awardResolutionFixture([{ officialName: '账号姓名', awardKind: 'individual', levelRaw: '二等奖' }]); const rowId = f.preview.rows[0].rowId;
  await patchOfficialAwardRow(f.actor, f.batchId, rowId, { expectedVersion: 1, decision: 'resolve', recipients: [{ recipientIndex: 0, decision: 'choose_candidate', candidate: f.pointer, verification: { method: 'account', reason: '核验' } }], advisors: [{ decision: 'manual', displayName: '合成老师' }], note: '核验' });
  const body = { expectedBatchVersion: 2, selectedRowIds: [rowId], grouping: [{ kind: 'individual', rowIds: [rowId], levelRaw: '二等奖' }] };
  await query("CREATE FUNCTION fail_award_atomic() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic atomic failure'; END $$");
  try {
    for (const table of ['official_award_member', 'official_award_advisor', 'official_award_audit_log']) {
      await query('CREATE TRIGGER fail_award_atomic BEFORE INSERT ON ' + table + ' FOR EACH ROW EXECUTE FUNCTION fail_award_atomic()');
      try { await assert.rejects(commitOfficialAwards(f.actor, f.batchId, randomUUID(), body)); }
      finally { await query('DROP TRIGGER fail_award_atomic ON ' + table); }
      assert.equal((await query('SELECT count(*)::int n FROM official_award WHERE origin_batch_id=$1', [f.batchId])).rows[0].n, 0);
      assert.equal((await query('SELECT count(*)::int n FROM official_award_person WHERE user_id=$1', [f.f.applicantUserId])).rows[0].n, 0);
      assert.equal((await getOfficialAwardImportPreview(f.actor, f.batchId)).version, 2);
    }
  } finally { await query('DROP FUNCTION fail_award_atomic()'); }
  assert.equal((await commitOfficialAwards(f.actor, f.batchId, randomUUID(), body)).createdAwardIds.length, 1);
});

test('official resolution requires explicit teachers and correction preserves stable advisor originals through reorder/remove/insert', async () => {
  const f = await awardResolutionFixture([{ officialName: '账号姓名', awardKind: 'individual', levelRaw: '二等奖', advisorNames: ['原文甲', '原文乙', '原文丙'] }]);
  const rowId = f.preview.rows[0].rowId;
  const pending = await patchOfficialAwardRow(f.actor, f.batchId, rowId, { expectedVersion: 1, decision: 'manual', note: '仅核实学生' });
  assert.equal(pending.rowStatus, 'pending');
  const preview = await getOfficialAwardImportPreview(f.actor, f.batchId);
  assert.ok(preview.rows[0].warnings.includes('ADVISOR_REVIEW_REQUIRED'));
  await patchOfficialAwardRow(f.actor, f.batchId, rowId, { expectedVersion: 2, decision: 'manual', advisors: [{ decision: 'manual', sourceAdvisorIndex: 0, displayName: '同名老师' }, { decision: 'manual', sourceAdvisorIndex: 1, displayName: '同名老师' }, { decision: 'manual', sourceAdvisorIndex: 2, displayName: '第三老师' }], note: '逐个明确老师' });
  const retained = await patchOfficialAwardRow(f.actor, f.batchId, rowId, { expectedVersion: 3, decision: 'manual', note: '保留既有明确老师决议' });
  assert.equal(retained.rowStatus, 'ready');
  const { createdAwardIds: [awardId] } = await commitOfficialAwards(f.actor, f.batchId, randomUUID(), { expectedBatchVersion: retained.batchVersion, selectedRowIds: [rowId], grouping: [{ kind: 'individual', rowIds: [rowId], levelRaw: '二等奖' }] });
  const original = (await query('SELECT * FROM official_award_advisor WHERE award_id=$1 ORDER BY sort_order', [awardId])).rows;
  const patch = (expectedVersion: number, teachers: typeof original) => changeOfficialAward(f.actor, awardId, 'patch', { expectedVersion, reason: '核对老师顺序与原文', fields: {}, advisors: teachers.map(t => ({ decision: 'manual', advisorId: t.id, displayName: t.display_name })) });
  await patch(1, [original[2], original[1], original[0]]);
  await patch(2, [original[1], original[0]]);
  await changeOfficialAward(f.actor, awardId, 'patch', { expectedVersion: 3, reason: '插入新老师', fields: {}, advisors: [{ decision: 'manual', displayName: '新老师' }, { decision: 'manual', advisorId: original[1].id, displayName: '同名老师' }, { decision: 'manual', advisorId: original[0].id, displayName: '同名老师' }] });
  const current = (await query('SELECT * FROM official_award_advisor WHERE award_id=$1 ORDER BY sort_order', [awardId])).rows;
  assert.deepEqual(current.map(t => t.official_name), [null, '原文乙', '原文甲']);
  assert.deepEqual(current.slice(1).map(t => t.id), [original[1].id, original[0].id]);
  await assert.rejects(changeOfficialAward(f.actor, awardId, 'patch', { expectedVersion: 4, reason: '拒绝外部老师', fields: {}, advisors: [{ decision: 'manual', advisorId: randomUUID(), displayName: '外部老师' }] }), { code: 'ADVISOR_SCOPE_DENIED' });
});

test('official resolution: correction/void concurrency keeps encrypted history and canonical effective facts exclude voided awards', async () => {
  const f = await awardResolutionFixture(); const body = await f.ready();
  const { createdAwardIds: [awardId] } = await commitOfficialAwards(f.actor, f.batchId, randomUUID(), body);
  const member = (await query('SELECT * FROM official_award_member WHERE award_id=$1', [awardId])).rows[0];
  await query("CREATE FUNCTION fail_award_correction() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic correction audit failure'; END $$");
  await query('CREATE TRIGGER fail_award_correction BEFORE INSERT ON official_award_audit_log FOR EACH ROW EXECUTE FUNCTION fail_award_correction()');
  try {
    await assert.rejects(changeOfficialAward(f.actor, awardId, 'patch', { expectedVersion: 1, reason: '故障不得残留更正', fields: { levelCode: 'first' }, members: [{ operation: 'remove', memberId: member.id }, { operation: 'create', fields: { officialName: '替换学生' } }], advisors: [{ decision: 'manual', displayName: '替换老师' }] }));
    await assert.rejects(changeOfficialAward(f.actor, awardId, 'void', { expectedVersion: 1, reason: '故障不得残留撤销' }));
    assert.deepEqual((await query('SELECT * FROM official_award_member WHERE award_id=$1', [awardId])).rows[0], member);
    assert.deepEqual((await query('SELECT version,status FROM official_award WHERE id=$1', [awardId])).rows[0], { version: 1, status: 'confirmed' });
    assert.equal((await query('SELECT count(*)::int n FROM official_award_advisor WHERE award_id=$1', [awardId])).rows[0].n, 0);
  } finally { await query('DROP TRIGGER fail_award_correction ON official_award_audit_log'); await query('DROP FUNCTION fail_award_correction()'); }
  await changeOfficialAward(f.actor, awardId, 'patch', { expectedVersion: 1, reason: '人工更正展示名，原文保留', fields: { levelCode: 'second' }, members: [{ operation: 'update', memberId: member.id, fields: { displayName: '更正展示名', college: '获奖时学院' } }] });
  const corrected = (await query('SELECT * FROM official_award_member WHERE id=$1', [member.id])).rows[0];
  assert.equal(corrected.official_name, '账号姓名'); assert.equal(corrected.display_name, '更正展示名'); assert.equal(corrected.person_id, null);
  await assert.rejects(query("UPDATE official_award SET level_raw='覆盖原文' WHERE id=$1", [awardId]), { code: '23514' });
  const operations = await Promise.allSettled([changeOfficialAward(f.actor, awardId, 'patch', { expectedVersion: 2, reason: '并发更正', fields: { awardYear: 2026 } }), changeOfficialAward(f.actor, awardId, 'void', { expectedVersion: 2, reason: '并发撤销' })]);
  assert.equal(operations.filter(v => v.status === 'fulfilled').length, 1);
  const current = (await query('SELECT * FROM official_award WHERE id=$1', [awardId])).rows[0];
  if (current.status !== 'voided') await changeOfficialAward(f.actor, awardId, 'void', { expectedVersion: 3, reason: '最终撤销' });
  const activeIds = (await getDb().select({ id: awardSchema.officialAwards.id }).from(awardSchema.officialAwards).where(effectiveOfficialAward)).map(v => v.id);
  assert.ok(!activeIds.includes(awardId));
  assert.equal((await query('SELECT count(*)::int n FROM official_award_member WHERE award_id=$1', [awardId])).rows[0].n, 1);
  const histories = (await query('SELECT changes_json FROM official_award_audit_log WHERE subject_id=$1 ORDER BY created_at', [awardId])).rows.map(v => v.changes_json);
  assert.ok(histories.length >= 3); assert.ok(!JSON.stringify(histories).includes('更正展示名'));
  assert.ok(histories.some(v => decryptAwardSource(v.historyCiphertext).includes('更正展示名')));
  await assert.rejects(query('DELETE FROM official_award WHERE id=$1', [awardId]), { code: '23514' });
});

async function officialAwardRosterFixture() {
  const f = await awardResolutionFixture([
    { awardKind: 'team', awardYear: 2026, subTrack: 'A', teamName: '=SUM(1,1)', awardTitleRaw: "中文' %_\\奖", levelRaw: '二等奖', levelCode: 'second', externalAwardNo: 'SYNTHETIC-A', recipients: [{ officialName: '同名', studentNo: '000001', college: '获奖时学院' }, { officialName: '同名' }], advisorNames: ['+老师甲', '=老师乙'] },
    { awardKind: 'individual', awardYear: 2025, subTrack: 'B', levelRaw: '二等奖', levelCode: 'second', externalAwardNo: 'SYNTHETIC-B', recipients: [{ officialName: '同名', studentNo: '000001' }] },
    { awardKind: 'individual', levelRaw: '金奖', levelCode: 'unclassified', externalAwardNo: 'SYNTHETIC-C', officialName: '无报名学生' },
  ]);
  for (const [index, row] of f.preview.rows.entries()) {
    const recipients = row.fields.recipients ?? [{ officialName: row.fields.officialName! }];
    await patchOfficialAwardRow(f.actor, f.batchId, row.rowId, { expectedVersion: 1, decision: 'resolve', recipients: recipients.map((_, recipientIndex) => ({ recipientIndex, decision: 'manual', ...(index < 2 && recipientIndex === 0 ? { verification: { method: 'student_no', schoolCode: 'SYNTHETIC-SCHOOL', reason: '受控合成学号证据' } } : {}) })), advisors: (row.fields.advisorNames ?? []).map(displayName => ({ decision: 'manual', displayName })), note: '逐个人工确认合成名单与老师' });
  }
  const committed = await commitOfficialAwards(f.actor, f.batchId, randomUUID(), { expectedBatchVersion: 4, selectedRowIds: f.preview.rows.map(r => r.rowId), grouping: f.preview.rows.map(row => ({ kind: row.fields.awardKind, rowIds: [row.rowId], levelRaw: row.fields.levelRaw })) });
  return { ...f, ids: committed.createdAwardIds };
}

test('official awards write switch blocks all mutations while preserving audited reads, files and history', async () => {
  const roster = await officialAwardRosterFixture();
  const draft = await awardResolutionFixture();
  const body = await draft.ready();
  const id = roster.ids[0], competition = roster.f.competitionId;
  const before = await listOfficialAwards(roster.actor, competition, {});
  const original = process.env.OFFICIAL_AWARDS_WRITES_ENABLED;
  try {
    process.env.OFFICIAL_AWARDS_WRITES_ENABLED = 'false';
    const denied = { status: 503, code: 'AWARD_READ_ONLY' };
    assert.equal(getOfficialAwardsCapabilities(roster.actor).canManageOfficialAwards, false);
    assert.equal(getOfficialAwardsCapabilities(roster.actor).canReadOfficialAwards, true);
    await assert.rejects(draft.persist(), denied);
    await assert.rejects(patchOfficialAwardRow(draft.actor, draft.batchId, body.selectedRowIds[0], { expectedVersion: 2, decision: 'ignore', note: '合成排除验证' }), denied);
    await assert.rejects(commitOfficialAwards(draft.actor, draft.batchId, randomUUID(), body), denied);
    await assert.rejects(changeOfficialAward(roster.actor, id, 'patch', { expectedVersion: 1, reason: '合成更正', fields: { teamName: '合成更正' } }), denied);
    await assert.rejects(changeOfficialAward(roster.actor, id, 'void', { expectedVersion: 1, reason: '合成撤销' }), denied);
    const current = await listOfficialAwards(roster.actor, competition, {});
    assert.deepEqual(current.permissions, { canExport: true, canCorrect: false, canVoid: false });
    assert.deepEqual(current.items, before.items);
    assert.equal((await getOfficialAwardImportPreview(draft.actor, draft.batchId)).version, body.expectedBatchVersion);
    const file = await exportOfficialAwards(roster.actor, competition, { format: 'csv', view: 'award' });
    assert.ok(file.body.includes('SYNTHETIC-A'));
    process.env.OFFICIAL_AWARDS_WRITES_ENABLED = 'invalid';
    await assert.rejects(draft.persist(), denied);
    process.env.OFFICIAL_AWARDS_WRITES_ENABLED = 'true';
    assert.equal((await commitOfficialAwards(draft.actor, draft.batchId, randomUUID(), body)).createdAwardIds.length, 1);
  } finally {
    if (original === undefined) delete process.env.OFFICIAL_AWARDS_WRITES_ENABLED;
    else process.env.OFFICIAL_AWARDS_WRITES_ENABLED = original;
  }
});

test('official roster: filter totals distinguish awards, student occurrences, verified people and unknown identities; pagination is stable', async () => {
  const f = await officialAwardRosterFixture();
  const all = await listOfficialAwards(f.actor, f.f.competitionId, {});
  assert.deepEqual(all.summary, { awardCount: 3, memberCount: 4, verifiedPersonCount: 1, unverifiedMemberCount: 2 });
  assert.equal(all.rowCount, 3); assert.equal(all.hasMore, false);
  const team = all.items.find(a => a.awardKind === 'team')!;
  assert.equal(team.members.length, 2); assert.equal(team.advisors.length, 2);
  assert.equal(team.members[0].college, '获奖时学院'); assert.equal(team.members[1].college, null);
  assert.ok(!JSON.stringify(all).includes('000001')); assert.ok(!JSON.stringify(all).includes('13800000000'));
  assert.equal((await listOfficialAwards(f.actor, f.f.competitionId, { year: 2026, level: 'second', subTrack: 'A' })).summary.awardCount, 1);
  assert.equal((await listOfficialAwards(f.actor, f.f.competitionId, { awardYear: 2026, levelCode: 'second' })).summary.awardCount, 1);
  for (const q of ["中文' %_\\奖", '%_', '\\', '+老师甲']) assert.equal((await listOfficialAwards(f.actor, f.f.competitionId, { q })).summary.awardCount, 1);
  for (const q of ["' OR 1=1 --", "'); DROP TABLE official_award; --", '不存在']) assert.equal((await listOfficialAwards(f.actor, f.f.competitionId, { q })).summary.awardCount, 0);
  const homonyms = await listOfficialAwards(f.actor, f.f.competitionId, { q: '同名' });
  assert.deepEqual(homonyms.summary, { awardCount: 2, memberCount: 3, verifiedPersonCount: 1, unverifiedMemberCount: 1 });
  for (const sort of ['confirmedAt', 'awardYear']) {
    const seen: string[] = []; let cursor: string | undefined;
    for (let page = 0; page < 4; page++) {
      const result = await listOfficialAwards(f.actor, f.f.competitionId, { limit: 1, sort, ...(cursor ? { cursor } : {}) });
      assert.equal(result.summary.awardCount, 3); assert.equal(result.rowCount, 1);
      seen.push(result.items[0].awardId); cursor = result.nextCursor ?? undefined;
      if (!result.hasMore) break;
    }
    assert.equal(new Set(seen).size, 3); assert.equal(seen.length, 3);
  }
  const years = await listOfficialAwards(f.actor, f.f.competitionId, { sort: 'awardYear' });
  assert.deepEqual(years.items.map(a => a.awardYear), [2026, 2025, null]);
  const first = await listOfficialAwards(f.actor, f.f.competitionId, { limit: 1 });
  await assert.rejects(listOfficialAwards(f.actor, f.f.competitionId, { cursor: first.nextCursor, level: 'second' }), { code: 'CURSOR_FILTER_MISMATCH' });
  await assert.rejects(listOfficialAwards(f.actor, f.f.competitionId, { cursor: first.nextCursor + 'x' }), { code: 'INVALID_CURSOR' });
  await assert.rejects(listOfficialAwards(f.actor, f.f.competitionId, { year: 2026, awardYear: 2026 }), { code: 'INVALID_QUERY' });
});

test('official roster: cursor preserves microseconds and can continue after its anchor is voided', async () => {
  const f = await awardResolutionFixture();
  const ids: string[] = [];
  for (const fraction of ['123401', '123402', '123403']) {
    const id = randomUUID(); ids.push(id);
    await query("INSERT INTO official_award(id,competition_id,origin_batch_id,award_kind,confirmed_at) VALUES($1,$2,$3,'individual',$4::timestamptz)", [id, f.f.competitionId, f.batchId, `2026-10-21T00:00:00.${fraction}Z`]);
    await query("INSERT INTO official_award_member(award_id,sort_order,official_name,display_name,snapshot_source) VALUES($1,0,'合成学生','合成学生','unknown')", [id]);
  }
  const first = await listOfficialAwards(f.actor, f.f.competitionId, { limit: 1 });
  assert.equal(first.items[0].awardId, ids[2]);
  await changeOfficialAward(f.actor, ids[2], 'void', { expectedVersion: 1, reason: '游标锚点撤销' });
  const second = await listOfficialAwards(f.actor, f.f.competitionId, { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items[0].awardId, ids[1]);
  const third = await listOfficialAwards(f.actor, f.f.competitionId, { limit: 1, cursor: second.nextCursor });
  assert.equal(third.items[0].awardId, ids[0]); assert.equal(third.hasMore, false);
});

test('official exports: both views and formats have explicit teachers, neutralized text, matching filters, private identity and durable audit', async () => {
  const f = await officialAwardRosterFixture();
  for (const format of ['csv', 'xlsx']) for (const view of ['award', 'member']) {
    const file = await exportOfficialAwards(f.actor, f.f.competitionId, { format, view, year: 2026 });
    if (format === 'csv') assert.ok(file.body.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])));
    else assert.equal(file.headers['Content-Type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.match(file.headers['Content-Disposition'], /^attachment; filename="official-awards-[a-f0-9-]+-(award|member)\.(csv|xlsx)"; filename\*=UTF-8''/);
    const workbook = XLSX.read(file.body, { type: 'buffer' }), sheet = workbook.Sheets[workbook.SheetNames[0]];
    assert.equal(workbook.SheetNames[0], format === 'xlsx' ? view === 'award' ? '奖项名单' : '获奖学生' : 'Sheet1');
    const records = XLSX.utils.sheet_to_json<Record<string, string>>(sheet, { raw: false });
    assert.equal(records.length, view === 'award' ? 1 : 2);
    assert.equal(records[0]['团队名称'], "'=SUM(1,1)"); assert.ok(records[0]['指导老师'].includes('老师甲')); assert.ok(records[0]['指导老师'].includes('老师乙'));
    assert.equal(records[0]['学生人次'], '2'); assert.ok(records.some(row => row['学号'].includes('000001')));
    assert.ok(!Object.keys(records[0]).some(key => /电话|手机|邮箱/.test(key)));
    for (const [key, cell] of Object.entries(sheet)) if (!key.startsWith('!')) assert.equal((cell as XLSX.CellObject).f, undefined);
    const audit = (await query("SELECT metadata_json FROM event_log WHERE metadata_json->>'requestId'=$1", [file.headers['X-Request-Id']])).rows[0].metadata_json;
    assert.equal(audit.rowCount, records.length); assert.equal(audit.actorId, f.actor.id); assert.equal(audit.competitionId, f.f.competitionId); assert.equal(audit.filterHash.length, 64);
    assert.equal(audit.format, format); assert.equal(audit.view, view); assert.ok(!JSON.stringify(audit).includes('000001'));
  }
  await readOfficialAwards(f.actor, f.f.competitionId, { year: 2026 }, 'list', async snapshot => {
    await changeOfficialAward(f.actor, f.ids[0], 'patch', { expectedVersion: 1, reason: '并发更正', fields: { levelCode: 'first' } });
    assert.equal(snapshot.awards[0].levelCode, 'second'); assert.equal(snapshot.summary.awardCount, 1);
  });
  assert.equal((await listOfficialAwards(f.actor, f.f.competitionId, { year: 2026, level: 'second' })).summary.awardCount, 0);
  await changeOfficialAward(f.actor, f.ids[0], 'void', { expectedVersion: 2, reason: '撤销后所有读取一致排除' });
  assert.equal((await listOfficialAwards(f.actor, f.f.competitionId, {})).summary.memberCount, 2);
  const empty = await exportOfficialAwards(f.actor, f.f.competitionId, { format: 'xlsx', view: 'member', year: 2026 });
  const book = XLSX.read(empty.body, { type: 'buffer' }); assert.equal(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]).length, 0);
});

test('official reads: foreign scope, stale roles, disabled users and audit failures fail closed, including empty downloads', async () => {
  const f = await awardResolutionFixture(), other = await awardResolutionFixture();
  assert.equal((await listOfficialAwards(f.actor, f.f.competitionId, {})).summary.awardCount, 0);
  const empty = await exportOfficialAwards(f.actor, f.f.competitionId, { format: 'csv', view: 'award' });
  assert.equal(empty.body.toString('utf8').split('\r\n').length, 1);
  await assert.rejects(listOfficialAwards(other.actor, f.f.competitionId, {}), { status: 403 });
  await assert.rejects(exportOfficialAwards(other.actor, f.f.competitionId, { format: 'xlsx', view: 'member' }), { status: 403 });
  await query("CREATE FUNCTION fail_official_read_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic read audit failure'; END $$");
  await query('CREATE TRIGGER fail_official_read_audit BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION fail_official_read_audit()');
  try {
    await assert.rejects(listOfficialAwards(f.actor, f.f.competitionId, {}));
    await assert.rejects(exportOfficialAwards(f.actor, f.f.competitionId, { format: 'csv', view: 'member' }));
  } finally { await query('DROP TRIGGER fail_official_read_audit ON event_log'); await query('DROP FUNCTION fail_official_read_audit()'); }
  await query('UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1', [f.actor.id]);
  await assert.rejects(listOfficialAwards(f.actor, f.f.competitionId, {}), { status: 403 });
  await query('UPDATE role_assignment SET revoked_at=NULL WHERE user_id=$1', [f.actor.id]);
  await query("UPDATE \"user\" SET status='disabled' WHERE id=$1", [f.actor.id]);
  await assert.rejects(exportOfficialAwards(f.actor, f.f.competitionId, { format: 'csv', view: 'award' }), { status: 403 });
});

test('official exports: 500 awards and 5000 students are inclusive bounds; overflow is 413 without truncation', async () => {
  const f = await awardResolutionFixture();
  const inserted = (await query("INSERT INTO official_award(competition_id,origin_batch_id,award_kind) SELECT $1,$2,'team' FROM generate_series(1,501) RETURNING id", [f.f.competitionId, f.batchId])).rows;
  await query("INSERT INTO official_award_member(award_id,sort_order,official_name,display_name,snapshot_source) SELECT a.id,n,'合成学生','合成学生','unknown' FROM official_award a CROSS JOIN generate_series(0,9) n WHERE a.origin_batch_id=$1", [f.batchId]);
  for (const view of ['award', 'member']) await assert.rejects(exportOfficialAwards(f.actor, f.f.competitionId, { format: 'csv', view }), { code: 'EXPORT_LIMIT', status: 413 });
  await changeOfficialAward(f.actor, inserted[0].id, 'void', { expectedVersion: 1, reason: '缩小到边界值' });
  for (const view of ['award', 'member']) {
    const file = await exportOfficialAwards(f.actor, f.f.competitionId, { format: 'csv', view });
    assert.equal(file.body.toString('utf8').split('\r\n').length - 1, view === 'award' ? 500 : 5000);
  }
  await query("INSERT INTO official_award_member(award_id,sort_order,official_name,display_name,snapshot_source) VALUES($1,10,'额外学生','额外学生','unknown')", [inserted[1].id]);
  await assert.rejects(exportOfficialAwards(f.actor, f.f.competitionId, { format: 'xlsx', view: 'member' }), { code: 'EXPORT_LIMIT' });
  assert.equal((await listOfficialAwards(f.actor, f.f.competitionId, { limit: 1 })).summary.memberCount, 5001);
});

test('official source cleanup is dry-run by default and deletes only old unreferenced objects', async () => {
  const { persist } = await officialAwardFixture();
  const batchId = (await persist()).batchId;
  const key = (await query('SELECT source_file_key FROM official_award_import_batch WHERE id=$1', [batchId])).rows[0].source_file_key as string;
  const orphan = await saveOfficialAwardSource(randomUUID(), Buffer.from('synthetic orphan'));
  const fresh = await saveOfficialAwardSource(randomUUID(), Buffer.from('synthetic fresh'));
  const file = (value: string) => path.join(storageRoot!, '.official-awards', path.posix.basename(value));
  const old = new Date(Date.now() - 48 * 60 * 60_000);
  await utimes(file(key), old, old); await utimes(file(orphan), old, old);
  for (const apply of [false, true]) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/cleanup-official-award-sources.ts', ...(apply ? ['--apply'] : [])], { encoding:'utf8', windowsHide:true, env:{...process.env,DATABASE_URL:url.toString()} });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout.trim()), { dryRun:!apply, orphaned:1, deleted:apply?1:0 });
    assert.ok(await stat(file(key))); assert.ok(await stat(file(fresh)));
    if(!apply) assert.ok(await stat(file(orphan)));
  }
  await assert.rejects(stat(file(orphan)), { code:'ENOENT' });
});

test('official source survives uploader account removal without mutating business audit', async () => {
  const { persist, actor } = await officialAwardFixture();
  const { batchId } = await persist();
  await query('DELETE FROM "user" WHERE id=$1', [actor.id]);
  const batch = (await query('SELECT uploaded_by FROM official_award_import_batch WHERE id=$1', [batchId])).rows[0];
  const audit = (await query('SELECT actor_user_id,action FROM official_award_audit_log WHERE subject_id=$1', [batchId])).rows[0];
  assert.equal(batch.uploaded_by, null); assert.equal(audit.actor_user_id, null); assert.equal(audit.action, 'import.created');
  assert.equal((await query('SELECT count(*)::int AS n FROM official_award_import_row WHERE batch_id=$1', [batchId])).rows[0].n, 2);
});

async function officialReportFixture() {
  const local = await officialAwardFixture(), other = await officialAwardFixture();
  const batch = await local.persist(), otherBatch = await other.persist();
  const people = [randomUUID(), randomUUID()];
  await query(`INSERT INTO official_award_person(id,user_id,verified_name,verify_method) VALUES($1,$2,'同名学生','account'),($3,NULL,'同名学生','manual')`, [people[0], local.actor.id, people[1]]);
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  for (const [i, id] of ids.entries()) await query(`INSERT INTO official_award(id,competition_id,origin_batch_id,award_kind,award_year,award_title_raw,level_code,status)
    VALUES($1,$2,$3,'team',$4,'=合成奖%_!','second',$5)`, [id, i === 3 ? other.f.competitionId : local.f.competitionId, i === 3 ? otherBatch.batchId : batch.batchId, i === 1 ? 2025 : 2026, i === 2 ? 'voided' : 'confirmed']);
  const put = async (award: string, position: number, person: string | null, college: string | null, major: string | null) => query(`INSERT INTO official_award_member(award_id,sort_order,person_id,official_name,display_name,identity_state,snapshot_source,college_snapshot,major_snapshot,grade_snapshot)
    VALUES($1,$2,$3,'同名学生','=同名学生',$4,'official',$5,$6,NULL)`, [award, position, person, person ? 'verified' : 'unverified', college, major]);
  await put(ids[0], 0, people[0], '甲院', '共同专业'); await put(ids[0], 1, people[1], '乙院', '共同专业'); await put(ids[0], 2, null, '  ', null);
  await put(ids[1], 0, people[0], '甲院', '另一专业'); await put(ids[2], 0, null, '撤销学院', null); await put(ids[3], 0, people[0], '保密学院', null);
  await query(`INSERT INTO official_award_advisor(award_id,sort_order,display_name,snapshot_source) VALUES($1,0,'老师不计学生','manual')`, [ids[0]]);
  return { local, other, people, ids };
}

test('official reports: scoped SQL reconciliation, nonadditive team groups, composite majors, unknowns and stable pagination', async () => {
  const { local, other, people } = await officialReportFixture();
  const input = { dimension: 'college', competitionId: local.f.competitionId };
  const { report } = await readOfficialAwardReport(local.actor, 'summary', input);
  assert.ok('dimension' in report); if (!('dimension' in report)) return;
  assert.deepEqual(report.totals, { awardCount: 2, memberCount: 4, verifiedPersonCount: 2, unverifiedMemberCount: 1 });
  assert.equal(report.items.reduce((sum, row) => sum + row.awardCount, 0), 4);
  assert.deepEqual(report.items.find(row => row.key[0] === '甲院'), { key: ['甲院'], label: '甲院', awardCount: 2, memberCount: 2, verifiedPersonCount: 1, unverifiedMemberCount: 0 });
  assert.equal(report.items.find(row => row.key[0] === null)?.memberCount, 1);
  assert.ok(!JSON.stringify(report).includes('保密学院')); assert.ok(!JSON.stringify(report).includes('撤销学院'));
  await query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES($1,'analytics_viewer','global')", [local.actor.id]);
  assert.deepEqual((await readOfficialAwardReport(local.actor, 'summary', { dimension: 'college' })).report.totals, report.totals); // No cross-grant scope splicing.
  for (const dimension of ['college', 'major', 'grade', 'person', 'year']) {
    const full = (await readOfficialAwardReport(local.actor, 'summary', { ...input, dimension })).report;
    const pages = await Promise.all(Array.from({ length: full.total }, (_, i) => readOfficialAwardReport(local.actor, 'summary', { ...input, dimension, page: i + 1, pageSize: 1 })));
    assert.deepEqual(pages.flatMap<unknown>(page => page.report.items), full.items);
    assert.ok(pages.every(page => page.report.datasetVersion === full.datasetVersion));
    if (dimension === 'major') assert.equal(full.total, 4);
    if (dimension === 'person') assert.equal(full.total, 3); // Same name, two identities + unknown.
  }
  const unknown = (await readOfficialAwardReport(local.actor, 'summary', { ...input, college: 'unknown' })).report;
  assert.equal(unknown.totals.unverifiedMemberCount, 1);
  const literal = (await readOfficialAwardReport(local.actor, 'summary', { ...input, q: '%_!' })).report;
  assert.equal(literal.totals.awardCount, 2);
  assert.equal((await readOfficialAwardReport(local.actor, 'summary', { ...input, q: "' OR 1=1 --" })).report.total, 0);
  await assert.rejects(readOfficialAwardReport(local.actor, 'summary', { dimension: 'college', competitionId: other.f.competitionId }), { status: 403 });
  assert.equal((await readOfficialAwardReport(local.actor, 'person', {}, people[0])).report.total, 2);
  await assert.rejects(readOfficialAwardReport(other.actor, 'person', {}, people[1]), { status: 404 });
  await query("INSERT INTO role_assignment(user_id,role,scope_type,competition_id) VALUES($1,'competition_admin','competition',$2)", [local.actor.id, other.f.competitionId]);
  assert.equal((await readOfficialAwardReport(local.actor, 'summary', { dimension: 'college' })).report.totals.awardCount, 3);
  const self = (await readOfficialAwardReport(local.actor, 'me', {})).report;
  assert.equal(self.total, 3); assert.ok('personId' in self); assert.equal(self.personId, people[0]); // Self can see own fact in another competition.
  assert.ok(!JSON.stringify(self).includes(people[1])); assert.ok(!JSON.stringify(self).includes('老师不计学生'));
  assert.ok(!JSON.stringify(self).includes('studentNo')); assert.ok(!JSON.stringify(self).includes('originBatchId'));
  await assert.rejects(readOfficialAwardReport(local.actor, 'me', { personId: people[1] }), /Unrecognized key/);
  await query('UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1', [local.actor.id]);
  await assert.rejects(readOfficialAwardReport(local.actor, 'summary', input), { status: 403 }); // stale actor is insufficient.
  assert.equal((await readOfficialAwardReport(local.actor, 'me', {})).report.total, 3);
  await query('UPDATE "user" SET status=\'disabled\' WHERE id=$1', [local.actor.id]);
  await assert.rejects(readOfficialAwardReport(local.actor, 'me', {}), { status: 401 });
});

test('official reports: CSV/XLSX parity, version conflict, correction/void visibility and fail-closed audited downloads', async () => {
  const { local, ids } = await officialReportFixture();
  const input = { dimension: 'college', competitionId: local.f.competitionId };
  const first = (await readOfficialAwardReport(local.actor, 'summary', input)).report;
  const exported = await readOfficialAwardReport(local.actor, 'summary', { ...input, format: 'csv', expectedVersion: first.datasetVersion }, undefined, true);
  assert.equal(exported.report.datasetVersion, first.datasetVersion);
  for (const report of [first, (await readOfficialAwardReport(local.actor, 'me', {})).report]) {
    const csvBytes = officialAwardReportFile(report, 'csv'); assert.equal(csvBytes.subarray(0, 3).toString('hex'), 'efbbbf');
    const csv = XLSX.read(csvBytes, { type: 'buffer', raw: true }), xlsx = XLSX.read(officialAwardReportFile(report, 'xlsx'), { type: 'buffer' });
    assert.deepEqual(XLSX.utils.sheet_to_json(csv.Sheets[csv.SheetNames[0]], { header: 1, defval: '' }), XLSX.utils.sheet_to_json(xlsx.Sheets[xlsx.SheetNames[0]], { header: 1, defval: '' }));
    if (!('dimension' in report)) assert.ok(csvBytes.toString().includes("'=合成奖"));
  }
  const audit = (await query("SELECT metadata_json FROM event_log WHERE metadata_json->>'requestId'=$1", [exported.requestId])).rows[0].metadata_json;
  assert.equal(audit.datasetVersion, first.datasetVersion); assert.equal(audit.rowCount, 3); assert.equal(audit.outcome, 'allowed');
  assert.ok(audit.grantIds.length); assert.ok(!JSON.stringify(audit).includes('同名学生'));
  await query("UPDATE official_award_member SET college_snapshot='更正学院' WHERE award_id=$1 AND sort_order=0", [ids[0]]);
  await assert.rejects(readOfficialAwardReport(local.actor, 'summary', { ...input, format: 'csv', expectedVersion: first.datasetVersion }, undefined, true), { status: 409 });
  await query("UPDATE official_award SET status='voided',version=version+1 WHERE id=$1", [ids[1]]);
  const next = (await readOfficialAwardReport(local.actor, 'summary', input)).report;
  assert.equal(next.totals.awardCount, 1); assert.ok(JSON.stringify(next).includes('更正学院'));
  await query("CREATE FUNCTION report_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type LIKE 'official_awards.%' THEN RAISE EXCEPTION 'synthetic audit unavailable'; END IF; RETURN NEW; END $$");
  await query('CREATE TRIGGER report_audit_failure BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION report_audit_failure()');
  try { await assert.rejects(readOfficialAwardReport(local.actor, 'summary', { ...input, format: 'xlsx' }, undefined, true)); }
  finally { await query('DROP TRIGGER report_audit_failure ON event_log'); await query('DROP FUNCTION report_audit_failure()'); }
});

test('official reports: export caps cover source facts and member rows even when groups fit one page', async () => {
  const { local, ids } = await officialReportFixture();
  const input = { dimension: 'grade', competitionId: local.f.competitionId, format: 'csv' };
  const batch = (await query('SELECT origin_batch_id FROM official_award WHERE id=$1', [ids[0]])).rows[0].origin_batch_id;
  await query(`INSERT INTO official_award(competition_id,origin_batch_id,award_kind) SELECT $1,$2,'individual' FROM generate_series(1,499)`, [local.f.competitionId, batch]);
  await assert.rejects(readOfficialAwardReport(local.actor, 'summary', input, undefined, true), { status: 413 });
  await query(`UPDATE official_award SET status='voided',version=version+1 WHERE competition_id=$1 AND id<>ALL($2::uuid[])`, [local.f.competitionId, ids]);
  await query(`INSERT INTO official_award_member(award_id,sort_order,official_name,display_name,snapshot_source) SELECT $1,n,'合成成员','合成成员','unknown' FROM generate_series(3,5000) n`, [ids[0]]);
  await assert.rejects(readOfficialAwardReport(local.actor, 'summary', input, undefined, true), { status: 413 });
});

test('official reports invalidate versions on linked identity changes with unchanged award/member projections', async () => {
  const { local, people, ids } = await officialReportFixture();
  const input = { dimension: 'college', competitionId: local.f.competitionId };
  let previous = (await readOfficialAwardReport(local.actor, 'summary', input)).report;
  for (const statement of ["UPDATE official_award_person SET verify_method='document' WHERE id=$1", "UPDATE official_award_person SET verified_name='重新核实姓名' WHERE id=$1", "UPDATE official_award_person SET verified_at=verified_at+interval '1 second' WHERE id=$1"]) {
    await query(statement, [people[0]]);
    const current = (await readOfficialAwardReport(local.actor, 'summary', input)).report;
    assert.deepEqual(current.items, previous.items); assert.deepEqual(current.totals, previous.totals);
    assert.notEqual(current.datasetVersion, previous.datasetVersion);
    await assert.rejects(readOfficialAwardReport(local.actor, 'summary', { ...input, format: 'csv', expectedVersion: previous.datasetVersion }, undefined, true), { status: 409 });
    previous = current;
  }
  await changeOfficialAward(local.actor, ids[0], 'patch', { expectedVersion: 1, fields: {}, reason: '老师更正也改变版本', advisors: [{ decision: 'manual', displayName: '更正老师' }] });
  await assert.rejects(readOfficialAwardReport(local.actor, 'summary', { ...input, format: 'xlsx', expectedVersion: previous.datasetVersion }, undefined, true), { status: 409 });
});

test('official reports export every group at the 5000-member boundary and aggregate larger sets within timeout', async () => {
  const { local, ids } = await officialReportFixture();
  await query(`INSERT INTO official_award_member(award_id,sort_order,official_name,display_name,snapshot_source,college_snapshot)
    SELECT $1,n,'合成学生','合成学生','unknown','院'||n FROM generate_series(3,4998) n`, [ids[0]]);
  const input = { dimension: 'college', competitionId: local.f.competitionId };
  const download = (await readOfficialAwardReport(local.actor, 'summary', { ...input, format: 'csv' }, undefined, true)).report;
  assert.equal(download.totals.memberCount, 5000); assert.equal(download.items.length, download.total);
  const batch = (await query('SELECT origin_batch_id FROM official_award WHERE id=$1', [ids[0]])).rows[0].origin_batch_id;
  // One local query at a time; 12000 extra facts, under 32 MiB of synthetic row data. No file exports.
  await query(`WITH inserted AS (INSERT INTO official_award(competition_id,origin_batch_id,award_kind)
    SELECT $1,$2,'individual' FROM generate_series(1,12000) RETURNING id)
    INSERT INTO official_award_member(award_id,sort_order,official_name,display_name,snapshot_source) SELECT id,0,'负载学生','负载学生','unknown' FROM inserted`, [local.f.competitionId, batch]);
  const started = performance.now();
  const large = (await readOfficialAwardReport(local.actor, 'summary', input)).report;
  const elapsedMs = performance.now() - started;
  assert.equal(large.totals.awardCount, 12002); assert.equal(large.totals.memberCount, 17000);
  assert.ok(elapsedMs < 10000, `report query took ${elapsedMs}ms`);
  console.log(JSON.stringify({ evidence: 'official-report-bounded-fingerprint', awards: 12002, members: 17000, elapsedMs }));
  await assert.rejects(readOfficialAwardReport(local.actor, 'summary', { ...input, format: 'csv' }, undefined, true), { status: 413 });
});


test("password reset increments session version atomically and rejects old Auth.js cookies", async () => {
  const f = await passwordResetFixture();
  const { encode } = await import("next-auth/jwt");
  const { NextRequest } = await import("next/server");
  const { handlers } = await import("@/lib/auth/auth");
  const old = await encode({ token: { uid: f.userId }, secret: process.env.AUTH_SECRET!, salt: "authjs.session-token" });
  const session = async (jwt: string) => (await handlers.GET(new NextRequest("http://localhost:3000/api/auth/session", { headers: { cookie: `authjs.session-token=${jwt}` } }))).json();
  assert.equal((await session(old)).user.id, f.userId);
  assert.equal((await resetPassword(f, "synthetic-version-password-18")).status, 200);
  assert.equal((await query('SELECT session_version FROM "user" WHERE id=$1', [f.userId])).rows[0].session_version, 1);
  assert.equal(await session(old), null);
  assert.equal(await resolveCurrentSessionUser(f.userId, 0), undefined);
  for (const version of [-1, "1", 1.1, NaN]) assert.equal(await resolveCurrentSessionUser(f.userId, version), undefined);
  const fresh = await encode({ token: { uid: f.userId, sessionVersion: 1 }, secret: process.env.AUTH_SECRET!, salt: "authjs.session-token" });
  assert.equal((await session(fresh)).user.id, f.userId);
  assert.equal((await resetPassword(f, "synthetic-replay-password-18")).status, 400);
  assert.equal((await query('SELECT session_version FROM "user" WHERE id=$1', [f.userId])).rows[0].session_version, 1);
});

test("analytics SQL isolates scopes, aggregates 10001 registrations, excludes PII and enforces lock budgets", async () => {
  const { getAdminAnalyticsData } = await import("@/server/repositories/observability-repository");
  const f = await fixture();
  const app = await submitApplicationService(f, { id: f.applicantUserId });
  const other = await fixture();
  await submitApplicationService(other, { id: other.applicantUserId });
  const notice = randomUUID();
  await query("INSERT INTO competition_notice(id,competition_id,title,content,status) VALUES($1,$2,'范围通知','PII-BODY','published')", [notice, f.competitionId]);
  for (const [targetType, targetId] of [["competition", f.competitionId], ["competition", other.competitionId], ["notice", notice], ["page", "published"]]) {
    await query("INSERT INTO event_log(event_type,target_type,target_id,metadata_json) SELECT 'view_competition_detail',$1,$2,'{\"email\":\"PII-EMAIL\"}' FROM generate_series(1,3)", [targetType, targetId]);
  }
  const data = await getAdminAnalyticsData([f.competitionId]);
  assert.deepEqual(data.competitions.map(row => row.id), [f.competitionId]);
  assert.deepEqual(data.applications.map(row => row.competitionId), [f.competitionId]);
  assert.deepEqual(data.notices.map(row => row.id), [notice]);
  assert.deepEqual(data.eventLogs.map(row => row.count).sort(), [3, 3]);
  assert.ok(data.eventLogs.every(row => row.targetId === f.competitionId || row.targetId === notice));
  for (const pii of ["账号姓名", f.email, f.studentId, f.phone, "PII-BODY", "PII-EMAIL"]) assert.ok(!JSON.stringify(data).includes(pii));
  assert.equal((await getAdminAnalyticsData([])).competitions.length, 0);
  assert.deepEqual((await getAdminAnalyticsData([])).eventLogs, []);
  const { form_version_id } = (await query("SELECT form_version_id FROM registration WHERE registration_no=$1", [app.id])).rows[0];
  const bulk = await query("INSERT INTO registration(registration_no,competition_id,form_version_id,applicant_user_id,apply_mode,status) SELECT replace(gen_random_uuid()::text,'-',''),$1,$2,$3,'individual','cancelled' FROM generate_series(1,10000) RETURNING id", [f.competitionId, form_version_id, f.applicantUserId]);
  try {
    const aggregated = await getAdminAnalyticsData([f.competitionId]);
    assert.equal(aggregated.applicationTotals.total, 10001);
    assert.equal(aggregated.applications.reduce((sum, row) => sum + row.total, 0), 10001);
    assert.equal(aggregated.applications.length, 2);
    assert.equal(aggregated.applicationTotals.activeApplicants, 1);
    assert.ok(Buffer.byteLength(JSON.stringify(aggregated)) < 10000);
  }
  finally { await query("DELETE FROM registration WHERE id=ANY($1::uuid[])", [bulk.rows.map(row => row.id)]); }
  const lock = await testPool.connect();
  try {
    await lock.query("BEGIN"); await lock.query("LOCK competition IN ACCESS EXCLUSIVE MODE");
    const started = performance.now();
    await assert.rejects(getAdminAnalyticsData([f.competitionId]), (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "55P03");
    assert.ok(performance.now() - started < 3000);
  } finally { await lock.query("ROLLBACK"); lock.release(); }
  assert.equal((await getAdminAnalyticsData([f.competitionId])).applications.length, 1);
});

test("admin performance: dashboard aggregates preserve scoped counts and empty buckets", async () => {
  const { getAdminDashboardData } = await import("@/server/repositories/observability-repository");
  const f = await fixture();
  const app = await submitApplicationService(f, { id: f.applicantUserId });
  // Keep the count fixture inside the week in both UTC CI and local app time;
  // the legacy dashboard interprets minute-formatted display times in host TZ.
  await query("UPDATE registration SET submitted_at=now()-interval '2 days' WHERE registration_no=$1", [app.id]);
  const notice = randomUUID();
  await query("INSERT INTO competition_notice(id,competition_id,title,content,status) VALUES($1,$2,'统计摘要','正文不应被读取','draft')", [notice, f.competitionId]);
  const scoped = await getAdminDashboardData([f.competitionId]);
  assert.equal(scoped.stats.competitions, 1);
  assert.equal(scoped.stats.applications, 1);
  assert.equal(scoped.stats.notices, 1);
  assert.equal(scoped.stats.users, 1);
  assert.equal(scoped.stats.pendingReviews, 1);
  assert.equal(scoped.reviewTrend.reduce((sum, row) => sum + row.total, 0), 1);
  await query("UPDATE registration SET status='approved' WHERE registration_no=$1", [app.id]);
  assert.equal((await getAdminDashboardData([f.competitionId])).stats.approvalRate, 100);
  const empty = await getAdminDashboardData([]);
  assert.ok(Object.values(empty.stats).every(value => value === 0));
  assert.ok(empty.reviewTrend.every(row => row.total === 0));
  assert.ok(empty.statusDistribution.every(row => row.total === 0));
});

test("admin performance: application SQL pages retain full totals, stable ties and scope", async () => {
  const { listApplicationPage } = await import("@/server/repositories/application-repository");
  const f = await fixture();
  const app = await submitApplicationService(f, { id: f.applicantUserId });
  const form = (await query("SELECT form_version_id FROM registration WHERE registration_no=$1", [app.id])).rows[0].form_version_id;
  await query("INSERT INTO registration(registration_no,competition_id,form_version_id,applicant_user_id,apply_mode,status,updated_at) SELECT replace(gen_random_uuid()::text,'-',''),$1,$2,$3,'individual','cancelled','2026-01-01' FROM generate_series(1,60)", [f.competitionId, form, f.applicantUserId]);
  const first = await listApplicationPage({ allowedCompetitionIds: [f.competitionId] }, 1, 50);
  const second = await listApplicationPage({ allowedCompetitionIds: [f.competitionId] }, 2, 50);
  assert.equal(first.total, 61); assert.equal(second.total, 61);
  assert.deepEqual([first.applications.length, second.applications.length], [50, 11]);
  assert.equal(new Set([...first.applications, ...second.applications].map(row => row.id)).size, 61);
  assert.deepEqual((await listApplicationPage({ allowedCompetitionIds: [] }, 1, 50)).applications, []);
  assert.equal((await listApplicationPage({ allowedCompetitionIds: [f.competitionId], status: 'submitted' }, 1, 50)).total, 1);
});

test("admin performance: user pages preserve Unicode, role and masked-email searches before and after backfill", async () => {
  const { listAdminUserPage } = await import("@/server/repositories/user-repository");
  const f = await fixture();
  const protectedFields = buildProtectedUserFields({ email: `xy-${randomUUID()}@masked-page.example.invalid` });
  await getDb().update((await import('@/lib/db/schema')).users).set({ ...protectedFields, name: '分页ＣＵＭＣＭ', college: '分页学院' }).where((await import('drizzle-orm')).eq((await import('@/lib/db/schema')).users.id, f.applicantUserId!));
  for (const keyword of ['cumcm', '分页学院', 'masked-page.example.invalid', 'xy***@masked-page.example.invalid']) {
    const expected = await listAdminUsers({ keyword });
    const actual = await listAdminUserPage({ keyword }, 1, 50);
    assert.deepEqual(actual.users.map(row => row.id).sort(), expected.map(row => row.id).sort());
    assert.equal(actual.total, expected.length);
  }
  await query('UPDATE "user" SET email_masked=NULL WHERE id=$1', [f.applicantUserId]);
  const legacy = await listAdminUserPage({ keyword: 'masked-page.example.invalid' }, 1, 50);
  assert.ok(legacy.users.some(row => row.id === f.applicantUserId));
  assert.equal((await listAdminUserPage({ keyword: protectedFields.emailMasked }, 2, 1)).users.length, 0);
});

test("admin performance: repeated notice reads preserve the first read timestamp", async () => {
  const { markNoticeIdsRead } = await import("@/server/repositories/notice-read-repository");
  const f = await fixture(); const notice = randomUUID();
  await query("INSERT INTO competition_notice(id,title,content,status) VALUES($1,'已读语义','正文','published')", [notice]);
  await markNoticeIdsRead(f.applicantUserId!, [notice]);
  await query("UPDATE notice_read_state SET read_at='2020-01-01T00:00:00Z' WHERE user_id=$1 AND notice_id=$2", [f.applicantUserId, notice]);
  await markNoticeIdsRead(f.applicantUserId!, [notice, notice]);
  assert.equal((await query("SELECT read_at FROM notice_read_state WHERE user_id=$1 AND notice_id=$2", [f.applicantUserId, notice])).rows[0].read_at.toISOString(), '2020-01-01T00:00:00.000Z');
});

test("admin performance: content summaries omit bodies while detail readers retain the complete text", async () => {
  const { listMyExperiencePosts, getPublishedPostsForUser, getExperiencePostForReview, listForReview, listPublishedPostsByCompetition } = await import('@/server/repositories/experience-post-repository');
  const { listNoticeSummaries } = await import('@/server/repositories/notice-repository');
  const f = await fixture();
  const body = '<p>完整经验正文 ' + '合成内容'.repeat(3000) + '</p>';
  const post = await createExperiencePost(f.applicantUserId!, { competitionId: f.competitionId, title: '摘要测试经验', content: body }, contentAdmin);
  assert.ok(post);
  await query("UPDATE experience_post SET status='published',published_at=now() WHERE id=$1", [post.id]);
  for (const rows of [await listMyExperiencePosts(f.applicantUserId!), await getPublishedPostsForUser(f.applicantUserId!), await listForReview('published'), await listPublishedPostsByCompetition(f.competitionId)]) {
    const summary = rows.find(row => row.id === post.id)!;
    assert.ok(summary); assert.equal('content' in summary, false); assert.equal('contentStorageKey' in summary, false);
    assert.ok(summary.excerpt.length <= 120);
  }
  assert.ok((await getExperiencePostForReview(post.id))?.content.includes('合成内容'.repeat(100)));
  const notice = await createNoticeService({ competitionId: f.competitionId, title: '摘要测试通知', content: body, status: 'draft' }, contentAdmin);
  const summary = (await listNoticeSummaries([f.competitionId])).find(row => row.id === notice!.id)!;
  assert.ok(summary); assert.equal('content' in summary, false); assert.ok(summary.excerpt.length <= 120);
  assert.ok((await getNoticeById(notice!.id))?.content.includes('合成内容'.repeat(100)));
});

test("notice lastOperator: tracks sequential admins, deactivated/deleted accounts, and legacy nulls without leaking PII", async () => {
  const { listNoticeSummaries, listNotices, listPublishedNotices } = await import('@/server/repositories/notice-repository');
  const f = await fixture();
  const adminAId = randomUUID();
  const adminBId = randomUUID();
  await query(
    `INSERT INTO "user"(id, name, email, status) VALUES ($1, '管理员甲', $2, 'active'), ($3, '管理员乙', $4, 'active')`,
    [adminAId, `admin-a-${adminAId}@example.test`, adminBId, `admin-b-${adminBId}@example.test`],
  );
  const actorA = { id: adminAId, role: "super_admin" as const, roles: ["super_admin" as const], scopedCompetitionIds: [] };
  const actorB = { id: adminBId, role: "super_admin" as const, roles: ["super_admin" as const], scopedCompetitionIds: [] };

  const created = await createNoticeService(
    { competitionId: f.competitionId, title: "操作人追踪通知", content: "<p>初稿</p>", status: "draft" },
    actorA,
  );
  assert.deepEqual(created?.lastOperator, { id: adminAId, name: "管理员甲", kind: "user" });
  assert.deepEqual(Object.keys(created!.lastOperator).sort(), ["id", "kind", "name"]);

  const published = await updateNoticeService(created!.id, { status: "published" }, actorB);
  assert.deepEqual(published?.lastOperator, { id: adminBId, name: "管理员乙", kind: "user" });

  // Withdrawn by Admin A and then edited by Admin B must each reflect the latest successful operator.
  const withdrawn = await updateNoticeService(created!.id, { status: "withdrawn" }, actorA);
  assert.deepEqual(withdrawn?.lastOperator, { id: adminAId, name: "管理员甲", kind: "user" });

  const edited = await updateNoticeService(
    created!.id,
    { title: "操作人追踪通知-修订", content: "<p>修订正文</p>", status: "published" },
    actorB,
  );
  assert.deepEqual(edited?.lastOperator, { id: adminBId, name: "管理员乙", kind: "user" });
  assert.ok(new Date(edited!.updatedAt).getTime() >= new Date(withdrawn!.updatedAt).getTime());

  const summaryAfterB = (await listNoticeSummaries([f.competitionId])).find((row) => row.id === created!.id);
  assert.deepEqual(summaryAfterB?.lastOperator, { id: adminBId, name: "管理员乙", kind: "user" });
  assert.equal(summaryAfterB?.updatedAt, edited!.updatedAt);

  // Cross-scope isolation: unrelated competition scope and empty scope must not read this notice.
  assert.equal(
    (await listNoticeSummaries([randomUUID()])).some((row) => row.id === created!.id),
    false,
  );
  assert.deepEqual(await listNoticeSummaries([]), []);
  assert.deepEqual(
    (await listNoticeSummaries(null)).find((row) => row.id === created!.id)?.lastOperator,
    { id: adminBId, name: "管理员乙", kind: "user" },
  );

  // Public notice DTO must not expose internal operator metadata.
  const pubRow = (await listPublishedNotices(20, 0)).find((row) => row.id === created!.id);
  assert.ok(pubRow);
  assert.equal("lastOperator" in pubRow, false);

  // Deactivated account still retains traceable display name.
  await query(`UPDATE "user" SET status = 'disabled' WHERE id = $1`, [adminBId]);
  const summaryDisabled = (await listNoticeSummaries([f.competitionId])).find((row) => row.id === created!.id);
  assert.deepEqual(summaryDisabled?.lastOperator, { id: adminBId, name: "管理员乙", kind: "user" });

  // Deleted updater (ON DELETE SET NULL with updated_at > created_at) must resolve to unknown, not fall back to creator A.
  await query(`UPDATE competition_notice SET updated_at = created_at + interval '1 minute' WHERE id = $1`, [created!.id]);
  await query(`DELETE FROM "user" WHERE id = $1`, [adminBId]);
  const summaryDeleted = (await listNoticeSummaries([f.competitionId])).find((row) => row.id === created!.id);
  assert.deepEqual(summaryDeleted?.lastOperator, { id: null, name: "未知", kind: "unknown" });

  // Deleted updater with updated_at = created_at and updated_by_kind='user' must also resolve to unknown, never creator A.
  const adminCId = randomUUID();
  await query(
    `INSERT INTO "user"(id, name, email, status) VALUES ($1, '管理员丙', $2, 'active')`,
    [adminCId, `admin-c-${adminCId}@example.test`],
  );
  const actorC = { id: adminCId, role: "super_admin" as const, roles: ["super_admin" as const], scopedCompetitionIds: [] };
  const sameTsNotice = await createNoticeService(
    { competitionId: f.competitionId, title: "等时间戳删除测试通知", content: "<p>初稿</p>", status: "draft" },
    actorA,
  );
  await updateNoticeService(sameTsNotice!.id, { title: "等时间戳删除测试通知-丙改" }, actorC);
  await query(`UPDATE competition_notice SET updated_at = created_at WHERE id = $1`, [sameTsNotice!.id]);
  await query(`DELETE FROM "user" WHERE id = $1`, [adminCId]);
  const sameTsSummary = (await listNoticeSummaries([f.competitionId])).find((row) => row.id === sameTsNotice!.id);
  assert.deepEqual(sameTsSummary?.lastOperator, { id: null, name: "未知", kind: "unknown" });
  assert.deepEqual((await getNoticeById(sameTsNotice!.id))?.lastOperator, { id: null, name: "未知", kind: "unknown" });

  // Legacy unedited row with updated_by = NULL and updated_at = created_at falls back to created_by.
  const legacyId = randomUUID();
  const legacyTs = new Date("2026-01-01T00:00:00.000Z");
  await query(
    `INSERT INTO competition_notice(id, competition_id, title, content, status, delivery_scope, created_by, updated_by, created_at, updated_at)
     VALUES ($1, $2, '历史未改通知', '正文', 'draft', 'competition', $3, NULL, $4, $4)`,
    [legacyId, f.competitionId, adminAId, legacyTs],
  );
  const legacyRow = (await listNotices()).find((row) => row.id === legacyId);
  assert.deepEqual(legacyRow?.lastOperator, { id: adminAId, name: "管理员甲", kind: "user" });

  // Legacy row with neither updated_by nor created_by resolves to unknown (not system).
  const orphanId = randomUUID();
  await query(
    `INSERT INTO competition_notice(id, competition_id, title, content, status, delivery_scope, created_by, updated_by, created_at, updated_at)
     VALUES ($1, $2, '历史无主通知', '正文', 'draft', 'competition', NULL, NULL, $3, $3)`,
    [orphanId, f.competitionId, legacyTs],
  );
  const orphanRow = (await listNoticeSummaries([f.competitionId])).find((row) => row.id === orphanId);
  assert.deepEqual(orphanRow?.lastOperator, { id: null, name: "未知", kind: "unknown" });

  // Explicit system-initiated update persists updated_by_kind='system' and resolves to 系统.
  const writeState = await getNoticeWriteState(orphanId);
  assert.ok(writeState);
  assert.equal(
    await updateNoticeRecord(orphanId, writeState!.version, { status: "withdrawn" }, undefined, "system"),
    true,
  );
  const systemRow = (await listNoticeSummaries([f.competitionId])).find((row) => row.id === orphanId);
  assert.deepEqual(systemRow?.lastOperator, { id: null, name: "系统", kind: "system" });
  assert.deepEqual((await getNoticeById(orphanId))?.lastOperator, { id: null, name: "系统", kind: "system" });
});

test("bulk review reuses the access lookup, deduplicates selected IDs and rechecks locked rows", async t => {
  const { getApplicationAccessMetadataBatch } = await import("@/server/repositories/application-repository");
  const a = await fixture(), b = await fixture();
  const first = await submitApplicationService(a, { id: a.applicantUserId });
  const second = await submitApplicationService(b, { id: b.applicantUserId });
  const observed = observePoolQueries(t);
  const metadata = await getApplicationAccessMetadataBatch([first.id, second.id]);
  const batch = { ids: [first.id, first.id], action: "approve" as const, comment: "审核",
    operator: reviewInput(a, first.id, "approve").operator };
  assert.deepEqual(await bulkReviewApplicationsService(batch, metadata), { updated: 1 });
  assert.equal(observed.filter(statement => statement.text.includes('from "registration"')).length, 1);
  assert.equal((await query("SELECT status FROM registration WHERE registration_no=$1", [second.id])).rows[0].status, "submitted");
  await withdrawApplicationService(second.id, undefined, { id: b.applicantUserId });
  assert.deepEqual(await bulkReviewApplicationsService({ ...batch, ids: [second.id] }, metadata), { updated: 0 });
  assert.equal((await query("SELECT status FROM registration WHERE registration_no=$1", [second.id])).rows[0].status, "withdrawn");
});

test("admin performance: bulk preflight rejects the whole selection before any writes", async () => {
  const a = await fixture(), b = await fixture();
  const first = await submitApplicationService(a, { id: a.applicantUserId });
  const second = await submitApplicationService(b, { id: b.applicantUserId });
  await withdrawApplicationService(second.id, undefined, { id: b.applicantUserId });
  await assert.rejects(bulkReviewApplicationsService({ ids: [first.id, second.id], action: 'approve', comment: '应无写入', operator: reviewInput(a, first.id, 'approve').operator }), /非法状态流转/);
  assert.equal((await query('SELECT status FROM registration WHERE registration_no=$1', [first.id])).rows[0].status, 'submitted');
  assert.equal((await query("SELECT count(*)::int AS n FROM registration_audit_log WHERE registration_id=(SELECT id FROM registration WHERE registration_no=$1) AND action='approve'", [first.id])).rows[0].n, 0);
});

test("admin performance: a batch waiting on a row lock rechecks the signed operator's current grant", async () => {
  const f = await fixture(); const app = await submitApplicationService(f, { id: f.applicantUserId });
  await query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES($1,'super_admin','global')", [f.applicantUserId]);
  const lock = await testPool.connect(); let operation: Promise<{updated:number}> | undefined;
  try {
    await lock.query('BEGIN'); await lock.query('SELECT id FROM registration WHERE registration_no=$1 FOR UPDATE', [app.id]);
    operation = bulkReviewApplicationsService({ ids: [app.id], action: 'approve', comment: '撤权后拒绝', operator: {
      ...reviewInput(f, app.id, 'approve').operator, sessionVersion: 0, sessionExpiresAt: Date.now() + 60000,
    } });
    await waitForDatabaseLock('%registration%', 'transactionid');
    await query('UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1', [f.applicantUserId]);
    await lock.query('COMMIT');
    assert.deepEqual(await operation, { updated: 0 });
    assert.equal((await query('SELECT status FROM registration WHERE registration_no=$1', [app.id])).rows[0].status, 'submitted');
  } finally { await lock.query('ROLLBACK'); await operation; lock.release(); }
});

async function batchPerformanceFixture() {
  const f = await fixture(); const app = await submitApplicationService(f, { id: f.applicantUserId });
  const form = (await query('SELECT form_version_id FROM registration WHERE registration_no=$1', [app.id])).rows[0].form_version_id;
  const rows = await query("INSERT INTO registration(registration_no,competition_id,form_version_id,applicant_user_id,apply_mode,status,payload_json) SELECT replace(gen_random_uuid()::text,'-',''),$1,$2,$3,'individual','submitted',jsonb_build_object('selectedSubTrack','perf-'||i) FROM generate_series(1,25) AS i RETURNING registration_no", [f.competitionId, form, f.applicantUserId]);
  return { f, ids: [app.id, ...rows.rows.map(row => row.registration_no as string)].sort() };
}

test("admin performance: a known aborted transaction is excluded from counts and later batches continue", async t => {
  const { f, ids } = await batchPerformanceFixture();
  const db = getDb(), transact = db.transaction.bind(db); let injected = false;
  t.mock.method(db, 'transaction', async (work: Parameters<typeof db.transaction>[0], config: Parameters<typeof db.transaction>[1]) => {
    if (injected) return transact(work, config);
    return transact(async tx => {
      const result = await work(tx);
      const changed = await tx.execute(sql`SELECT 1 FROM registration WHERE competition_id=${f.competitionId}::uuid AND status='approved' LIMIT 1`);
      if (changed.rows.length) {
        injected = true;
        throw Object.assign(new Error('synthetic serialization abort'), { code: '40001' });
      }
      return result;
    }, config);
  });
  const unrelated = await db.transaction(tx => tx.execute(sql`SELECT 1::int AS ok`));
  assert.equal(unrelated.rows[0].ok, 1);
  const result = await bulkReviewApplicationsService({ ids, action: 'approve', comment: '回滚计数', operator: reviewInput(f, ids[0], 'approve').operator });
  assert.deepEqual(result, { updated: 1 });
  const statuses = await query('SELECT status,count(*)::int AS n FROM registration WHERE registration_no=ANY($1::text[]) GROUP BY status', [ids]);
  assert.equal(statuses.rows.find(row => row.status === 'approved').n, 1);
  assert.equal(statuses.rows.find(row => row.status === 'submitted').n, 25);
});

test("admin performance: an uncertain commit stops execution without claiming the committed batch was unwritten", async t => {
  const { BulkReviewUncertainCommitError } = await import('@/server/services/application-service');
  const { f, ids } = await batchPerformanceFixture();
  const db = getDb(), transact = db.transaction.bind(db);
  t.mock.method(db, 'transaction', async (work: Parameters<typeof db.transaction>[0], config: Parameters<typeof db.transaction>[1]) => {
    await transact(work, config);
    throw Object.assign(new Error('synthetic lost COMMIT reply'), { code: 'ECONNRESET' });
  });
  await assert.rejects(bulkReviewApplicationsService({ ids, action: 'approve', comment: '未知提交核对', operator: reviewInput(f, ids[0], 'approve').operator }), error => {
    assert.ok(error instanceof BulkReviewUncertainCommitError); assert.equal(error.confirmedUpdated, 0); return true;
  });
  assert.equal((await query("SELECT count(*)::int AS n FROM registration WHERE registration_no=ANY($1::text[]) AND status='approved'", [ids])).rows[0].n, 25);
  assert.equal((await query("SELECT count(*)::int AS n FROM registration WHERE registration_no=ANY($1::text[]) AND status='submitted'", [ids])).rows[0].n, 1);
});
test("admin performance: user SQL paging retains JS Unicode casing even with a C database collation", async () => {
  const { listAdminUserPage } = await import('@/server/repositories/user-repository');
  const f = await fixture();
  const protectedEmail = buildProtectedUserFields({ email: `di-${randomUUID()}@ä.example.invalid` });
  await query('UPDATE "user" SET name=$1,college=$2,email=$3,email_hash=$4,email_ciphertext=$5,email_masked=$6 WHERE id=$7', ['İ ΟΣ Ä', '测试 Ä 学院', protectedEmail.email, protectedEmail.emailHash, protectedEmail.emailCiphertext, protectedEmail.emailMasked, f.applicantUserId]);
  for (const [keyword, mode] of [['i̇ ος ä', 'exact'], ['ä', 'fuzzy'], ['测试 ä 学院', 'exact'], ['ä.example.invalid', 'fuzzy']] as const) {
    const expected = await listAdminUsers({ keyword, mode });
    const actual = await listAdminUserPage({ keyword, mode }, 1, 50);
    assert.deepEqual(actual.users.map(row => row.id).sort(), expected.map(row => row.id).sort());
  }
});
test("admin performance: competition pages preserve the old table's full keyword match set", async () => {
  const { listAdminCompetitionPage } = await import('@/server/repositories/competition-repository');
  const { matchSearchText } = await import('@/lib/search');
  const entries = [
    { id: randomUUID(), title: 'ＡＬＰＨＡ 数学', department: '算法学院', status: 'draft', recognition: 'school_listed', category: 'category-secret' },
    { id: randomUUID(), title: '普通比赛', department: '其他学院', status: 'finished', recognition: 'national_listed', category: 'category-secret' },
    { id: randomUUID(), title: 'ÖΣ', department: '外语学院', status: 'upcoming', recognition: 'unlisted', category: 'category-secret' },
  ];
  for (const row of entries) await query("INSERT INTO competition(id,slug,title,category,summary,department,status,recognition,search_text) VALUES($1::uuid,$1::text,$2,$3,'synthetic',$4,$5,$6,$7)", [row.id, row.title, row.category, row.department, row.status, row.recognition, makeSearchProjection({title:row.title,category:row.category,department:row.department})]);
  for (const q of ['alpha other', 'draft', 'school_listed', 'öς', 'category-secret', '算法']) {
    const request = parseSearchQuery(new URLSearchParams({ q }));
    const expected = entries.filter(row => [row.title, row.department, row.status, row.recognition].some(value => matchSearchText(value, request) > 0));
    const actual = await listAdminCompetitionPage(entries.map(row => row.id), request);
    assert.deepEqual(actual.competitions.map(row => row.id).sort(), expected.map(row => row.id).sort(), q);
    assert.equal(actual.total, expected.length);
  }
  await query('UPDATE competition SET title=$1 WHERE id=$2', ['fresh-alpha', entries[0].id]);
  assert.equal((await query('SELECT search_text FROM competition WHERE id=$1', [entries[0].id])).rows[0].search_text, null);
  assert.equal((await listAdminCompetitionPage([entries[0].id], parseSearchQuery(new URLSearchParams({q:'fresh-alpha'})))).total, 1);
  const prefix = randomUUID().slice(0, 24), missingIds: string[] = [];
  for (let index = 1; index <= 260; index++) missingIds.push(prefix + index.toString(16).padStart(12, '0'));
  await query("INSERT INTO competition(id,slug,title,category,summary,department,status) SELECT id::uuid,id,CASE WHEN ordinal=260 THEN 'fallbackneedle' ELSE 'nonmatching' END,'synthetic','synthetic','synthetic','draft' FROM unnest($1::text[]) WITH ORDINALITY AS rows(id,ordinal)", [missingIds]);
  const late = await listAdminCompetitionPage(missingIds, parseSearchQuery(new URLSearchParams({q:'fallbackneedle'})));
  assert.equal(late.total, 1); assert.deepEqual(late.competitions.map(row => row.id), [missingIds[259]]);
  assert.equal('description' in late.competitions[0], false);
});

test("admin performance: an individual audit failure rolls back that record but not the other batch records", async () => {
  const a = await fixture(), b = await fixture();
  const first = await submitApplicationService(a, { id: a.applicantUserId });
  const second = await submitApplicationService(b, { id: b.applicantUserId });
  const identity = (await query('SELECT id FROM registration WHERE registration_no=$1', [first.id])).rows[0].id;
  await query("CREATE FUNCTION fail_performance_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.registration_id='" + identity + "'::uuid AND NEW.action='approve' THEN RAISE EXCEPTION 'SyntheticAuditFailure'; END IF; RETURN NEW; END $$");
  await query('CREATE TRIGGER fail_performance_audit BEFORE INSERT ON registration_audit_log FOR EACH ROW EXECUTE FUNCTION fail_performance_audit()');
  try {
    assert.deepEqual(await bulkReviewApplicationsService({ ids: [first.id, second.id], action: 'approve', comment: '独立审计回滚', operator: reviewInput(a, first.id, 'approve').operator }), { updated: 1 });
    assert.equal((await query('SELECT status FROM registration WHERE registration_no=$1', [first.id])).rows[0].status, 'submitted');
    assert.equal((await query('SELECT status FROM registration WHERE registration_no=$1', [second.id])).rows[0].status, 'approved');
    assert.equal((await query("SELECT count(*)::int AS n FROM registration_audit_log WHERE registration_id=$1 AND action='approve'", [identity])).rows[0].n, 0);
  } finally { await query('DROP TRIGGER fail_performance_audit ON registration_audit_log'); await query('DROP FUNCTION fail_performance_audit()'); }
});

test("registration history records public transitions, extension, reopening and correction atomically", async () => {
  const seed = await fixture();
  const operator = { role: "super_admin" as const, userId: seed.applicantUserId! };
  const start = new Date(Date.now() - 86400000), end = new Date(Date.now() + 86400000);
  const created = await createCompetitionService({ ...competitionContentInput(randomUUID()),
    registrationStartAt: start, registrationEndAt: end }, operator);
  const competitionId = created.id;
  const windows = async () => (await query("SELECT * FROM competition_registration_window WHERE competition_id=$1 ORDER BY effective_from,window_version", [competitionId])).rows;
  const publications = async () => (await query("SELECT * FROM competition_registration_publication WHERE competition_id=$1 ORDER BY recorded_at", [competitionId])).rows;
  assert.equal((await windows()).length, 1);
  assert.equal((await publications()).length, 0);
  const change = (toStatus: "upcoming" | "registration_open") =>
    changeCompetitionStatusService({ competitionId, operator, toStatus, reason: "按计划开放" });
  await change("upcoming");
  assert.equal((await publications()).length, 0);
  await change("registration_open");
  const first = (await publications())[0];
  assert.equal(first.source, "status-transition");
  assert.ok(first.occurred_at > start);
  await assert.rejects(change("registration_open"), /非法比赛状态流转/);
  const extended = new Date(end.getTime() + 86400000);
  await updateCompetitionService({ competitionId, operator, changes: { registrationEndAt: extended }, reason: "延期" });
  const versions = await windows();
  assert.equal(versions.length, 2);
  assert.equal(versions[0].episode_id, versions[1].episode_id);
  assert.equal(versions[1].window_version, 2);
  assert.equal(versions[0].end_at.getTime(), end.getTime());
  assert.equal(versions[0].effective_to.getTime(), versions[1].effective_from.getTime());
  assert.deepEqual(await publications(), [first]);
  const correction = { supersedesId: first.id, occurredAt: new Date(start.getTime() - 3600000).toISOString(),
    reason: "核对提前开放", evidence: "合成发布凭证" };
  await assert.rejects(updateCompetitionService({ competitionId, operator: { ...operator, role: "competition_admin", scopedCompetitionIds: [] },
    changes: {}, registrationHistory: { publicationCorrection: correction } }), /作用域/);
  await assert.rejects(updateCompetitionService({ competitionId, operator,
    changes: { title: "不能残留", registrationEndAt: new Date(extended.getTime() + 100) },
    registrationHistory: { publicationCorrection: { ...correction, occurredAt: extended.toISOString() } } }), /非未来时间/);
  assert.equal((await windows()).length, 2);
  assert.equal((await getCompetitionById(competitionId))?.title, created.title);
  await updateCompetitionService({ competitionId, operator, changes: {}, registrationHistory: { publicationCorrection: correction } });
  await assert.rejects(updateCompetitionService({ competitionId, operator, changes: {}, registrationHistory: { publicationCorrection: correction } }), /已更正/);
  assert.equal((await publications()).length, 2);
  const effective = await getCurrentPublication(competitionId);
  assert.equal(effective?.occurredAt.toISOString(), correction.occurredAt);
  assert.equal(effective?.source, "admin-attested");
  const reopen = { commandId: randomUUID(), reason: "重新征集" };
  const changes = { registrationStartAt: new Date(extended.getTime() + 86400000), registrationEndAt: new Date(extended.getTime() + 172800000) };
  for (let i = 0; i < 2; i++) await updateCompetitionService({ competitionId, operator, changes, registrationHistory: { reopen } });
  const history = await windows();
  assert.equal(history.length, 3);
  assert.equal(history[2].window_version, 1);
  assert.notEqual(history[2].episode_id, history[1].episode_id);
  await assert.rejects(updateCompetitionService({ competitionId, operator, changes: { registrationEndAt: changes.registrationStartAt } }), /必须早于/);
  await assert.rejects(updateCompetitionService({ competitionId, operator, changes: { registrationEndAt: end } }), /必须早于/);
  assert.equal((await windows()).length, 3);
});

test("observing legacy schedules is bounded, idempotent and never guesses public time", async () => {
  const id = (await fixture()).competitionId;
  const observe = async (apply: boolean) => {
    let cursor: string | null = null;
    let inserted = 0;
    for (;;) {
      const { rows } = await query("SELECT * FROM observe_registration_windows($1, 20, $2)", [cursor, apply]);
      inserted += rows[0].inserted;
      if (rows[0].scanned < 20) return inserted;
      cursor = rows[0].next_after;
    }
  };
  await assert.rejects(query("SELECT * FROM observe_registration_windows(NULL,501,true)"), /1..500/);
  assert.equal(await observe(false), 0);
  const window = async () => (await query("SELECT start_at,end_at,source FROM competition_registration_window WHERE competition_id=$1", [id])).rows;
  assert.equal((await window()).length, 0);
  assert.ok(await observe(true) > 0);
  assert.equal(await observe(true), 0);
  assert.deepEqual(await window(), [{ start_at: null, end_at: null, source: "observed-current" }]);
  assert.equal(await getCurrentPublication(id), null);
});

test("submit and resubmit revisions use command time and all status facts retain their precise order", async () => {
  const input = await fixture();
  const actor = { id: input.applicantUserId };
  const registration = await submitApplicationService(input, actor);
  await reviewApplicationService(reviewInput(input, registration.id, "reject"));
  await updateApplicationService(registration.id, input, actor);
  await reviewApplicationService(reviewInput(input, registration.id, "approve"));
  const events = (await query(`SELECT a.id, a.action, a.event_order, a.revision_no, a.created_at, v.created_at AS submitted_at
    FROM registration r JOIN registration_audit_log a ON a.registration_id=r.id
    LEFT JOIN registration_revision v ON v.registration_id=r.id AND v.revision_no=a.revision_no
    WHERE r.registration_no=$1 ORDER BY a.created_at, a.event_order, a.id`, [registration.id])).rows;
  assert.deepEqual(events.map(e => [e.action, e.revision_no]), [["submit", 1], ["reject", 1], ["resubmit", 2], ["approve", 2]]);
  assert.equal(new Set(events.map(e => e.id)).size, 4);
  assert.equal(new Set(events.map(e => e.event_order)).size, 4);
  for (const event of [events[0], events[2]]) assert.equal(event.created_at.getTime(), event.submitted_at.getTime());
});

const verifiedEnvironmentTests = new WeakSet<TestContext>();
async function verifiedRegistrationFixture(t: TestContext, withPending = false, existingInput?: SubmitApplicationInput) {
  const input = existingInput ?? await fixture();
  const memberId = randomUUID(), teamId = randomUUID(), applicationId = randomUUID();
  const captainMembership = randomUUID(), memberMembership = randomUUID(), scope = input.competitionId + ":" + input.selectedSubTrack;
  const oldEnabled = process.env.TEAM_ENROLLMENT_ENABLED, oldIds = process.env.TEAM_ENROLLMENT_COMPETITION_IDS;
  process.env.TEAM_ENROLLMENT_ENABLED = "true";
  process.env.TEAM_ENROLLMENT_COMPETITION_IDS = [oldIds, input.competitionId].filter(Boolean).join(",");
  if (!verifiedEnvironmentTests.has(t)) {
    verifiedEnvironmentTests.add(t);
    t.after(() => { if (oldEnabled === undefined) delete process.env.TEAM_ENROLLMENT_ENABLED; else process.env.TEAM_ENROLLMENT_ENABLED = oldEnabled;
    if (oldIds === undefined) delete process.env.TEAM_ENROLLMENT_COMPETITION_IDS; else process.env.TEAM_ENROLLMENT_COMPETITION_IDS = oldIds; });
  }
  const client = await testPool.connect();
  let pendingId: string | undefined;
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO "user"(id,name,email,student_no,college,major,grade,phone) VALUES($1,'已确认队员',$2,'202600002','金融学院','金融学','2026','13800000001')`, [memberId, memberId + "@example.invalid"]);
    await client.query(`INSERT INTO competition_team(id,competition_id,selected_sub_track,scope_key,captain_user_id,name,description,recruitment_text,capacity,version)
      VALUES($1,$2,$5,$3,$4,'已确认队伍','','',3,2)`, [teamId,input.competitionId,scope,input.applicantUserId,input.selectedSubTrack]);
    await client.query(`INSERT INTO team_join_application(id,team_id,competition_id,scope_key,applicant_user_id,attempt_no,status,message)
      VALUES($1,$2,$3,$4,$5,1,'approved','本人申请')`, [applicationId,teamId,input.competitionId,scope,memberId]);
    await client.query(`INSERT INTO team_membership(id,team_id,competition_id,scope_key,user_id,role,origin,origin_application_id) VALUES
      ($1,$2,$3,$4,$5,'captain','create',NULL),($6,$2,$3,$4,$7,'member','review',$8)`,
      [captainMembership,teamId,input.competitionId,scope,input.applicantUserId,memberMembership,memberId,applicationId]);
    if (withPending) {
      pendingId = randomUUID(); const waitingUser = randomUUID();
      await client.query(`INSERT INTO "user"(id,name,email) VALUES($1,'待审同学',$2)`, [waitingUser,waitingUser+'@example.invalid']);
      await client.query(`INSERT INTO team_join_application(id,team_id,competition_id,scope_key,applicant_user_id,attempt_no,status,message)
        VALUES($1,$2,$3,$4,$5,1,'pending_admin_review','等待复审')`, [pendingId,teamId,input.competitionId,scope,waitingUser]);
    }
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
  const request = { competitionId: input.competitionId, mode: "team" as const, teamId, expectedTeamVersion: 2, selectedSubTrack: input.selectedSubTrack, statement: "合成报名", advisors: input.advisors };
  return { input, request, memberId, memberMembership, teamId, pendingId };
}

test("verified registration uses confirmed identities, freezes once under twenty replays and expires pending applications", async t => {
  const f = await verifiedRegistrationFixture(t, true);
  const results = await Promise.all(Array.from({length:20}, () => submitApplicationService(f.request, {id:f.input.applicantUserId}, "same-submit-key")));
  assert.equal(new Set(results.map(row=>row.id)).size,1);
  const [{rows:[registration]}, {rows:members}, {rows:[team]}] = await Promise.all([
    query('SELECT * FROM registration WHERE registration_no=$1',[results[0].id]),
    query('SELECT * FROM registration_team_member WHERE registration_id=(SELECT id FROM registration WHERE registration_no=$1) ORDER BY sort_order',[results[0].id]),
    query('SELECT * FROM competition_team WHERE id=$1',[f.teamId]),
  ]);
  assert.equal(registration.membership_source,"verified_team"); assert.equal(registration.team_version,2);
  assert.equal(team.status,"frozen"); assert.equal(team.version,3);
  assert.deepEqual(members.filter(row=>row.member_role!=='advisor').map(row=>row.member_user_id),[f.input.applicantUserId,f.memberId]);
  assert.equal(members[1].membership_id,f.memberMembership); assert.ok(members[1].email_ciphertext); assert.notEqual(members[1].email,f.memberId+'@example.invalid');
  assert.equal((await query('SELECT count(*)::int AS n FROM registration_revision WHERE registration_id=$1',[registration.id])).rows[0].n,1);
  assert.equal((await query("SELECT count(*)::int AS n FROM team_action_log WHERE team_id=$1 AND action='registration.freeze'",[f.teamId])).rows[0].n,1);
  assert.equal((await query('SELECT status FROM team_join_application WHERE id=$1',[f.pendingId])).rows[0].status,'expired');
  assert.equal((await query('SELECT count(*)::int AS n FROM team_notification_outbox WHERE application_id=$1',[f.pendingId])).rows[0].n,1);
  await assert.rejects(submitApplicationService({...f.request,statement:'其他内容'},{id:f.input.applicantUserId},'same-submit-key'), /请求编号/);
  await query(`UPDATE "user" SET name='更名队员',email=$2 WHERE id=$1`,[f.memberId,f.memberId+'-new@example.invalid']);
  assert.equal((await getApplicationDetailForUser({applicationId:results[0].id,userId:f.memberId,email:'unrelated@example.invalid'}))?.readOnly,true);
  assert.equal(await getApplicationDetailForUser({applicationId:results[0].id,userId:randomUUID(),email:f.memberId+'@example.invalid'}),undefined);
  const {listApplicationsVisibleToUser,listApplicationsForExport}=await import('@/server/repositories/application-repository');
  assert.ok((await listApplicationsVisibleToUser({userId:f.memberId})).some(row=>row.id===results[0].id));
  const exported=await listApplicationsForExport({competitionId:f.input.competitionId}); assert.equal(exported[0].teamMembers,'已确认队员');
});

test("verified registration rejects noncaptain, stale version, client identities, closed window and manual bypass", async t => {
  const f=await verifiedRegistrationFixture(t);
  await assert.rejects(submitApplicationService(f.request,{id:f.memberId},'member-submit-key'),/仅当前队长/);
  await assert.rejects(submitApplicationService({...f.request,expectedTeamVersion:1},{id:f.input.applicantUserId},'stale-submit-key'),/成员已变化/);
  await assert.rejects(submitApplicationService({...f.request,teamMembers:f.input.teamMembers},{id:f.input.applicantUserId},'forged-submit-key'));
  await assert.rejects(submitApplicationService({...f.input,teamId:f.teamId,expectedTeamVersion:2},{id:f.input.applicantUserId},'manual-roster-key'));
  await query("UPDATE competition SET registration_end_at=now() WHERE id=$1",[f.input.competitionId]);
  await assert.rejects(submitApplicationService(f.request,{id:f.input.applicantUserId},'closed-submit-key'),/组队开放时间/);
  assert.equal((await query('SELECT count(*)::int AS n FROM registration WHERE competition_id=$1',[f.input.competitionId])).rows[0].n,0);
});

test("optional manual registration cannot claim confirmed membership or freeze a team", async t => {
  const f = await verifiedRegistrationFixture(t);
  const saved = await submitApplicationService(f.input, { id: f.input.applicantUserId });
  const { rows: [registration] } = await query("SELECT membership_source,team_id,team_version FROM registration WHERE registration_no=$1", [saved.id]);
  assert.deepEqual(registration, { membership_source: "legacy_manual", team_id: null, team_version: null });
  const { rows: [team] } = await query("SELECT status,version FROM competition_team WHERE id=$1", [f.teamId]);
  assert.deepEqual(team, { status: "recruiting", version: 2 });
});

test("confirmed roster accepts a 200-character subtrack and never counts non-students", async t => {
  const input = await fixture();
  input.selectedSubTrack = "赛".repeat(200);
  await query("UPDATE competition SET sub_tracks_json=$1 WHERE id=$2", [JSON.stringify([input.selectedSubTrack]), input.competitionId]);
  const f = await verifiedRegistrationFixture(t, false, input);
  await query(`UPDATE "user" SET analytics_student_kind='teacher' WHERE id=$1`, [f.memberId]);
  const saved = await submitApplicationService(f.request, { id: input.applicantUserId }, "long-track-signup");
  const { rows } = await query(`SELECT p.user_id, p.identity_source FROM registration_participant p
    JOIN registration r ON p.registration_id=r.id WHERE r.registration_no=$1 ORDER BY p.source_slot`, [saved.id]);
  assert.deepEqual(rows.map(row => [row.user_id, row.identity_source]), [[null, "unknown-account-kind"], [null, "non-student"]]);
});

test("verified team analytics count distinct teams and only confirmed students across revisions", async t => {
  const { getParticipationCompetitions } = await import("@/server/repositories/participation-repository");
  const { parseParticipationQuery } = await import("@/lib/admin/participation-query");
  const f = await verifiedRegistrationFixture(t);
  const { applicantUserId, competitionId } = f.input;
  const actor = { id: applicantUserId };
  const overview = async () => getDb().transaction(async tx => {
    const params = parseParticipationQuery(new URLSearchParams(), "list");
    return (await getParticipationCompetitions(tx, [competitionId], params, new Date().toISOString()))[0];
  });
  await query(`UPDATE "user" SET analytics_student_kind='student' WHERE id IN ($1,$2)`, [applicantUserId, f.memberId]);
  const registration = await submitApplicationService(f.request, actor, "verified-analytics");
  const first = await overview();
  assert.deepEqual([first.counts.teamCount, first.teamCoverage, first.counts.participantCount,
    first.counts.platformParticipantCount, first.counts.unresolvedMemberRecordCount], [1, "complete", 2, 2, 0]);

  await query("UPDATE registration SET status='rejected' WHERE registration_no=$1", [registration.id]);
  await query(`UPDATE "user" SET analytics_student_kind='unknown' WHERE id IN ($1,$2)`, [applicantUserId, f.memberId]);
  await updateApplicationService(registration.id, f.request, actor, "verified-analytics-again");
  const { rows } = await query(`SELECT p.revision_no, p.user_id FROM registration_participant p
    JOIN registration r ON p.registration_id=r.id WHERE r.registration_no=$1 AND p.identity_trust='verified'
    ORDER BY p.revision_no,p.source_slot`, [registration.id]);
  assert.deepEqual(rows.map(r => [r.revision_no, r.user_id]),
    [[1, applicantUserId], [1, f.memberId], [2, applicantUserId], [2, f.memberId]]);
  assert.equal((await overview()).counts.teamCount, 1);

  const legacy = await fixture();
  process.env.TEAM_ENROLLMENT_ENABLED = "false";
  await submitApplicationService({ ...legacy, competitionId, selectedSubTrack: "B" }, { id: legacy.applicantUserId });
  const mixed = await overview();
  assert.deepEqual([mixed.counts.teamRegistrationRecordCount, mixed.counts.teamCount, mixed.teamCoverage,
    mixed.counts.participantCount], [2, null, "partial", 2]);
});

test("verified registration uses the competition minimum for both the confirmed roster and its frozen revision", async t => {
  const { commandTeam } = await import("@/server/repositories/team-repository");
  const f = await verifiedRegistrationFixture(t);
  const actor = { id: f.input.applicantUserId };
  const member = await resolveCurrentSessionUser(f.memberId);
  assert.ok(member);
  const left = await commandTeam(f.teamId, "leave", { expectedVersion: 2 },
    { actor: member, idempotencyKey: "solo-leave", requestId: randomUUID() });
  const request = { ...f.request, expectedTeamVersion: left.teamVersion };
  await assert.rejects(submitApplicationService(request, actor, "solo-submit"), { code: "MEMBERS_INVALID", status: 422 });
  await query("UPDATE competition SET min_team_size=1 WHERE id=$1", [request.competitionId]);
  const saved = await submitApplicationService(request, actor, "solo-submit");
  assert.equal(saved.membershipSource, "verified_team");
  assert.equal((await query("SELECT status FROM competition_team WHERE id=$1", [f.teamId])).rows[0].status, "frozen");
  await query("UPDATE registration SET status='rejected' WHERE registration_no=$1", [saved.id]);
  await query("UPDATE competition SET min_team_size=3 WHERE id=$1", [request.competitionId]);
  await assert.rejects(updateApplicationService(saved.id, request, actor, "solo-resubmit"), { code: "MEMBERS_INVALID", status: 422 });
  await query("UPDATE competition SET min_team_size=1 WHERE id=$1", [request.competitionId]);
  const updated = await updateApplicationService(saved.id, request, actor, "solo-resubmit");
  assert.equal(updated.revisionNo, 2);
  const members = await query(`SELECT member_user_id FROM registration_team_member m JOIN registration r ON r.id=m.registration_id
    WHERE r.registration_no=$1 AND m.member_role<>'advisor'`, [saved.id]);
  assert.deepEqual(members.rows, [{ member_user_id: actor.id }]);
});

test("verified registration resubmission retains identity snapshots and revisions after profile changes", async t => {
  const f=await verifiedRegistrationFixture(t);
  const original=await submitApplicationService(f.request,{id:f.input.applicantUserId},'first-submit-key');
  const {rows:[before]}=await query('SELECT * FROM registration_revision WHERE registration_id=(SELECT id FROM registration WHERE registration_no=$1)',[original.id]);
  await query("UPDATE registration SET status='rejected' WHERE registration_no=$1",[original.id]);
  await query(`UPDATE "user" SET name='修改后的姓名',student_no='202699999',email=$2 WHERE id=$1`,[f.input.applicantUserId,randomUUID()+'@example.invalid']);
  await query(`UPDATE "user" SET name='修改后的队员',student_no='202688888' WHERE id=$1`,[f.memberId]);
  const updated=await updateApplicationService(original.id,{...f.request,statement:'补交说明'},{id:f.input.applicantUserId},'resubmit-key');
  assert.equal(updated.revisionNo,2);
  const {rows:revisions}=await query('SELECT * FROM registration_revision WHERE registration_id=$1 ORDER BY revision_no',[before.registration_id]);
  assert.deepEqual(revisions[0],before);
  assert.equal(revisions[1].applicant_snapshot_json.name,'账号姓名');
  assert.equal(revisions[1].team_snapshot_json[1].name,'已确认队员');
  assert.equal(revisions[1].payload_snapshot_json.statement,'补交说明');
  await updateApplicationService(original.id,{...f.request,statement:'补交说明'},{id:f.input.applicantUserId},'resubmit-key');
  assert.equal((await query('SELECT count(*)::int AS n FROM registration_revision WHERE registration_id=$1',[before.registration_id])).rows[0].n,2);
});

test("verified registration and roster freeze roll back together when expiration notification fails", async t => {
  const f=await verifiedRegistrationFixture(t,true);
  await query(`CREATE FUNCTION fail_verified_notice() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic outbox failure'; END $$`);
  await query(`CREATE TRIGGER fail_verified_notice BEFORE INSERT ON team_notification_outbox FOR EACH ROW EXECUTE FUNCTION fail_verified_notice()`);
  try {
    await assert.rejects(submitApplicationService(f.request,{id:f.input.applicantUserId},'rollback-key'));
    assert.equal((await query('SELECT status FROM competition_team WHERE id=$1',[f.teamId])).rows[0].status,'recruiting');
    assert.equal((await query('SELECT count(*)::int AS n FROM registration WHERE competition_id=$1',[f.input.competitionId])).rows[0].n,0);
    assert.equal((await query('SELECT status FROM team_join_application WHERE id=$1',[f.pendingId])).rows[0].status,'pending_admin_review');
    assert.equal((await query('SELECT count(*)::int AS n FROM registration_command_receipt WHERE actor_id=$1',[f.input.applicantUserId])).rows[0].n,0);
  } finally {await query('DROP TRIGGER fail_verified_notice ON team_notification_outbox'); await query('DROP FUNCTION fail_verified_notice()');}
});


test("verified registration and member leave keep a coherent frozen roster in one hundred concurrent groups", async t => {
  const { commandTeam } = await import('@/server/repositories/team-repository');
  for (let group=0;group<100;group++) {
    const f=await verifiedRegistrationFixture(t);
    const member=await resolveCurrentSessionUser(f.memberId);
    assert.ok(member);
    const results=await Promise.allSettled([
      submitApplicationService(f.request,{id:f.input.applicantUserId},'race-submit-'+group),
      commandTeam(f.teamId,'leave',{expectedVersion:2},{actor:member,idempotencyKey:'race-leave-'+group,requestId:randomUUID()}),
    ]);
    assert.equal(results.filter(result=>result.status==='fulfilled').length,1,'race group '+group);
    const rejected = results.find(result => result.status === 'rejected');
    assert.ok(rejected && rejected.status === 'rejected');
    assert.match(rejected.reason.message, /成员已变化|至少两名|记录已变化|队伍已冻结/, 'only a business conflict may lose the race');
    const {rows:[team]}=await query('SELECT status,version FROM competition_team WHERE id=$1',[f.teamId]);
    const {rows:registrations}=await query('SELECT id,team_version FROM registration WHERE team_id=$1',[f.teamId]);
    const {rows:[count]}=await query("SELECT count(*)::int AS n FROM team_membership WHERE team_id=$1 AND status='active'",[f.teamId]);
    if (results[0].status==='fulfilled') {
      assert.equal(team.status,'frozen');assert.equal(count.n,2);assert.equal(registrations.length,1);assert.equal(registrations[0].team_version,2);
      assert.equal((await query("SELECT count(*)::int AS n FROM registration_team_member WHERE registration_id=$1 AND member_role IN ('leader','member')",[registrations[0].id])).rows[0].n,2);
    } else {assert.equal(team.status,'recruiting');assert.equal(count.n,1);assert.equal(registrations.length,0);}
  }
});

test("verified registration rechecks deadline after waiting for the roster lock", async t => {
  const f=await verifiedRegistrationFixture(t);
  await query("UPDATE competition SET registration_end_at=clock_timestamp()+interval '1 second' WHERE id=$1",[f.input.competitionId]);
  const blocker=await testPool.connect();
  let result: Promise<unknown>|undefined;
  try {
    await blocker.query('BEGIN');await blocker.query('SELECT id FROM competition_team WHERE id=$1 FOR UPDATE',[f.teamId]);
    result=submitApplicationService(f.request,{id:f.input.applicantUserId},'deadline-lock-key').then(value=>({value}),error=>({error}));
    await waitForDatabaseLock('%competition_team%','transactionid');
    await blocker.query('SELECT pg_sleep(1.1)');await blocker.query('COMMIT');
    const outcome=await result as {error?:Error};assert.match(outcome.error?.message ?? '',/组队开放时间/);
    assert.equal((await query('SELECT count(*)::int AS n FROM registration WHERE team_id=$1',[f.teamId])).rows[0].n,0);
  } finally {await blocker.query('ROLLBACK');blocker.release();await result;}
});

test("verified registration refuses a revoked or expired session after user lock wait", async t => {
  for (const kind of ['revoked','expired']) {
    const f=await verifiedRegistrationFixture(t);const blocker=await testPool.connect();let result:Promise<unknown>|undefined;
    const actor={id:f.input.applicantUserId,source:'authjs' as const,sessionVersion:0,sessionExpiresAt:Date.now()+(kind==='expired'?700:60_000)};
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM "user" WHERE id=$1 FOR UPDATE',[f.input.applicantUserId]);
      if(kind==='revoked')await blocker.query('UPDATE "user" SET session_version=session_version+1 WHERE id=$1',[f.input.applicantUserId]);
      result=submitApplicationService(f.request,actor,'session-lock-'+kind).then(value=>({value}),error=>({error}));
      await waitForDatabaseLock('%from "user"%','transactionid');
      if(kind==='expired')await blocker.query('SELECT pg_sleep(0.8)');
      await blocker.query('COMMIT');
      const outcome=await result as {error?:Error};assert.match(outcome.error?.message ?? '',/登录会话已失效/);
      assert.equal((await query('SELECT count(*)::int AS n FROM registration WHERE team_id=$1',[f.teamId])).rows[0].n,0);
    } finally{await blocker.query('ROLLBACK');blocker.release();await result;}
  }
});


test("verified registration preserves synthetic historical personal and manual snapshots byte for byte", async t => {
  const legacy=await fixture(), individual=await fixture();
  await query("UPDATE competition SET registration_mode='individual',max_team_size=1 WHERE id=$1",[individual.competitionId]);
  const personal={...individual,mode:'individual' as const,teamName:undefined,teamMembers:undefined};
  const originals=await Promise.all([submitApplicationService(legacy,{id:legacy.applicantUserId}),submitApplicationService(personal,{id:personal.applicantUserId})]);
  const snapshotHash=async()=>{
    const revisions=await query('SELECT revision_no,payload_snapshot_json,team_snapshot_json,applicant_snapshot_json FROM registration_revision WHERE registration_id IN (SELECT id FROM registration WHERE registration_no=ANY($1)) ORDER BY registration_id,revision_no',[originals.map(row=>row.id)]);
    const members=await query('SELECT * FROM registration_team_member WHERE registration_id IN (SELECT id FROM registration WHERE registration_no=ANY($1)) ORDER BY registration_id,sort_order',[originals.map(row=>row.id)]);
    return createHash('sha256').update(JSON.stringify([revisions.rows,members.rows])).digest('hex');
  };
  const before=await snapshotHash();
  const fresh=await fixture();
  const f=await verifiedRegistrationFixture(t,false,{...fresh,competitionId:legacy.competitionId});
  const verified=await submitApplicationService(f.request,{id:f.input.applicantUserId},'history-new-submit');
  await query("UPDATE registration SET status='rejected' WHERE registration_no=$1",[verified.id]);
  await updateApplicationService(verified.id,{...f.request,statement:'确认来源补交'},{id:f.input.applicantUserId},'history-resubmit');
  assert.equal(await snapshotHash(),before);
  const {rows}=await query('SELECT membership_source,team_id,team_version FROM registration WHERE registration_no=ANY($1)',[originals.map(row=>row.id)]);
  assert.ok(rows.every(row=>row.membership_source==='legacy_manual'&&row.team_id===null&&row.team_version===null));
  assert.equal((await query('SELECT count(*)::int AS n FROM registration_team_member WHERE registration_id IN (SELECT id FROM registration WHERE registration_no=ANY($1)) AND (member_user_id IS NOT NULL OR membership_id IS NOT NULL)',[originals.map(row=>row.id)])).rows[0].n,0);
});
