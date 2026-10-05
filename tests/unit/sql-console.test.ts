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

test("SQL preview accepts the same public draft as execution", { todo: "Known pre-existing #38 defect: validate does not translate public catalog names. Remove TODO with #38 fix." }, async () => {
  const admin = actor("super_admin");
  const table = (await getSqlConsoleSchema(admin)).tables.find(table => table.label === "比赛分析视图")!;
  const validation = await validateSqlConsoleQuery(admin, draft(table.tableName, table.defaultSelect));
  assert.equal(validation.valid, true);
  assert.match(validation.sql, /view_[0-9a-f]{8}/);
  assert.doesNotMatch(validation.sql, /analytics_competitions/);
});
