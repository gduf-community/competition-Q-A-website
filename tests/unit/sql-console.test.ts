import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionUser } from "@/lib/auth/session";
import type { UserRole } from "@/lib/types";
import type { SqlConsoleQueryDraft } from "@/lib/admin/sql-console-types";
import { getSqlConsoleSchema, validateSqlConsoleQuery, runSqlConsoleQuery } from "@/server/services/admin-sql-console";

const actor = (role: UserRole, roles: UserRole[] = [role]): SessionUser => ({ name: "合成测试账号", role, roles, scopedCompetitionIds: [], scopedClubSlugs: [], source: "authjs" });
const draft = (from: string, select: string[]): SqlConsoleQueryDraft => ({ from, select, joins: [], where: [], groupBy: [], having: [], orderBy: [], limit: 100 });

test("SQL public catalog preserves role unions and excludes personal data", async () => {
  for (const [role, count] of [["super_admin", 8], ["temporary_admin", 8], ["business_admin", 6], ["competition_admin", 4], ["analytics_viewer", 5], ["security_admin", 2], ["supervisor", 0], ["student_user", 0], ["club_admin", 0]] as const) {
    const schema = await getSqlConsoleSchema(actor(role));
    assert.equal(schema.tables.length, count, role);
    assert.equal(schema.maxLimit, 1000);
    assert.deepEqual(schema.roleTables, schema.tables.map(table => table.tableName));
    for (const table of schema.tables) {
      assert.match(table.tableName, /^view_[0-9a-f]{8}$/);
      assert.ok(table.fields.every(field => /^col_[0-9a-f]{10}$/.test(field.fieldName)));
    }
    assert.doesNotMatch(JSON.stringify(schema), /student_no|phone_enc|email_enc|payload_json|password_hash/);
  }
  const combined = await getSqlConsoleSchema(actor("student_user", ["student_user", "competition_admin", "security_admin"]));
  assert.equal(combined.tables.length, 6);
});

test("SQL validation and execution reject forbidden tables, fields, functions and joins before database access", async () => {
  const admin = actor("super_admin");
  const base = draft("analytics_competitions", ["analytics_competitions.title"]);
  for (const query of [draft("user", ["user.password_hash"]), { ...base, select: ["analytics_competitions.phone"] }, { ...base, select: ["pg_sleep(10)"] }, { ...base, joins: [{ type: "inner" as const, table: "analytics_registration_summary", on: "analytics_competitions.title = analytics_registration_summary.competition_title" }] }]) {
    const validation = await validateSqlConsoleQuery(admin, query);
    assert.equal(validation.valid, false);
    assert.ok(validation.errors.length > 0);
    await assert.rejects(runSqlConsoleQuery(admin, query));
  }
  for (const role of ["student_user", "supervisor", "security_admin"] as const) {
    assert.equal((await validateSqlConsoleQuery(actor(role), base)).valid, false);
    await assert.rejects(runSqlConsoleQuery(actor(role), base));
  }
});

test("SQL preview accepts the same public draft as execution", async () => {
  const admin = actor("super_admin");
  const table = (await getSqlConsoleSchema(admin)).tables.find(table => table.label === "比赛分析视图")!;
  const validation = await validateSqlConsoleQuery(admin, draft(table.tableName, table.defaultSelect));
  assert.equal(validation.valid, true);
  assert.match(validation.sql, /view_[0-9a-f]{8}/);
  assert.doesNotMatch(validation.sql, /analytics_competitions/);
});

test("pure evaluation preserves joins, grouping, nulls and typed projection", async () => {
  const { prepareSqlConsoleQuery, applyJoin, projectRows, applyConditions, MAX_SQL_CONSOLE_WORK } = await import("@/server/services/sql-console-query");
  const query = { ...draft("analytics_competitions", ["analytics_competitions.title", "count(*) as total"]), joins: [{type: "left" as const, table: "analytics_registration_summary", on: "analytics_competitions.competition_id = analytics_registration_summary.competition_id"}] };

  query.groupBy = ["analytics_competitions.title"];
  const plan = prepareSqlConsoleQuery(actor("super_admin"), query);
  assert.ok(!("valid" in plan));
  const rows = [{"analytics_competitions.competition_id":"one", "analytics_competitions.title":"中文"}, {"analytics_competitions.competition_id":"two", "analytics_competitions.title":null}];
  const joinRows = [{"analytics_registration_summary.competition_id":"one"}, {"analytics_registration_summary.competition_id":"one"}];
  const joined = applyJoin(rows, joinRows, plan.joins[0], {remainingWork:MAX_SQL_CONSOLE_WORK});
  assert.deepEqual(projectRows(joined,plan), [{analytics_competitions__title:"中文",total:2}, {analytics_competitions__title:null,total:1}]);
  assert.equal(applyConditions(joined,[{field:"analytics_competitions.title",operator:"is null"}]).length,1);
  assert.deepEqual(projectRows([],plan), []);
});

test("JOIN expansion is rejected before LIMIT and work exhaustion stops evaluation", async t => {
  const { prepareSqlConsoleQuery, applyJoin, MAX_SQL_CONSOLE_WORK, MAX_SQL_CONSOLE_INTERMEDIATE_ROWS, assertSqlConsoleRowBudget, consumeSqlConsoleWork } = await import("@/server/services/sql-console-query");
  const plan = prepareSqlConsoleQuery(actor("super_admin"), {...draft("analytics_competitions",["analytics_competitions.title"]),limit:1,joins:[{type:"inner",table:"analytics_registration_summary",on:"analytics_competitions.competition_id = analytics_registration_summary.competition_id"}]});
  assert.ok(!("valid" in plan));
  const source = Array.from({length:1000},()=>({"analytics_competitions.competition_id":"same"}));
  const target = Array.from({length:1000},()=>({"analytics_registration_summary.competition_id":"same"}));
  const started = performance.now();
  assert.throws(()=>applyJoin(source,target,plan.joins[0],{remainingWork:MAX_SQL_CONSOLE_WORK}),/中间结果/);
  t.diagnostic("1,000 x 1,000 synthetic JOIN rejected at " + MAX_SQL_CONSOLE_INTERMEDIATE_ROWS + " rows in " + (performance.now()-started).toFixed(1) + "ms; this is local fixture evidence, not an SLA.");
  assert.throws(()=>applyJoin(source,target,plan.joins[0],{remainingWork:0}),/计算量/);
  assert.doesNotThrow(()=>assertSqlConsoleRowBudget(MAX_SQL_CONSOLE_INTERMEDIATE_ROWS));
  assert.throws(()=>assertSqlConsoleRowBudget(MAX_SQL_CONSOLE_INTERMEDIATE_ROWS+1),/中间结果/);
  assert.throws(()=>consumeSqlConsoleWork({remainingWork:10},11),/计算量/);
});
