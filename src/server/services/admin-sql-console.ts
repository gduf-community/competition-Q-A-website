import type { SessionUser } from "@/lib/auth/session";
import type { SqlConsoleSchemaPayload, SqlConsoleQueryDraft, SqlConsoleValidationResult, SqlConsoleQueryResult } from "@/lib/admin/sql-console-types";
import { getVisibleTables, sqlConsolePublicCatalog, MAX_SQL_CONSOLE_LIMIT, toInternalSqlConsoleQueryDraft, toPublicSqlConsoleValidationResult, toPublicSqlConsoleQueryResult } from "./sql-console-catalog";
import { prepareSqlConsoleQuery, applyJoin, applyConditions, projectRows, MAX_SQL_CONSOLE_WORK, assertSqlConsoleRowBudget, consumeSqlConsoleWork } from "./sql-console-query";
import type { PreparedQuery } from "./sql-console-query";
import { isDemoDataEnabled, assertDatabaseUrl } from "@/lib/db/config";
import { buildSqlConsoleContext, loadQualifiedTableRows } from "./sql-console-loaders";

export async function getSqlConsoleSchema(sessionUser: SessionUser): Promise<SqlConsoleSchemaPayload> {
  const visibleInternalTableNames = new Set(
    getVisibleTables(sessionUser).map((item) => item.tableName),
  );
  const tables = sqlConsolePublicCatalog.publicTables.filter((table) => {
    const internalTableName =
      sqlConsolePublicCatalog.publicToInternalTableName.get(table.tableName) ??
      table.tableName;
    return visibleInternalTableNames.has(internalTableName);
  });
  return {
    tables,
    roleTables: tables.map((item) => item.tableName),
    maxLimit: MAX_SQL_CONSOLE_LIMIT,
  };
}

export async function validateSqlConsoleQuery(
  sessionUser: SessionUser,
  queryDraft: SqlConsoleQueryDraft,
): Promise<SqlConsoleValidationResult> {
  const prepared = prepareSqlConsoleQuery(
    sessionUser,
    toInternalSqlConsoleQueryDraft(queryDraft),
  );
  if ("valid" in prepared) {
    return toPublicSqlConsoleValidationResult(prepared);
  }

  return toPublicSqlConsoleValidationResult({
    valid: true,
    sql: prepared.sql,
    warnings: prepared.warnings,
    errors: [],
  });
}

async function executeSqlConsoleQuery(
  sessionUser: SessionUser,
  prepared: PreparedQuery,
): Promise<SqlConsoleQueryResult> {
  if (!isDemoDataEnabled()) assertDatabaseUrl();
  const startedAt = Date.now();
  const context = buildSqlConsoleContext(sessionUser);
  const budget = { remainingWork: MAX_SQL_CONSOLE_WORK };
  let rows = await loadQualifiedTableRows(prepared.table.tableName, context);

  assertSqlConsoleRowBudget(rows.length);
  consumeSqlConsoleWork(budget, rows.length * prepared.table.fields.length);

  for (const join of prepared.joins) {
    const joinRows = await loadQualifiedTableRows(join.table.tableName, context);
    assertSqlConsoleRowBudget(joinRows.length);
    consumeSqlConsoleWork(budget, joinRows.length * join.table.fields.length);
    rows = applyJoin(rows, joinRows, join, budget);
  }

  // Reserve work before loops, including worst-case sorting and aggregation passes.
  const sortingWork = Math.ceil(Math.log2(Math.max(rows.length, 2))) * prepared.orderBy.length;
  consumeSqlConsoleWork(budget, rows.length * (
    prepared.where.length + prepared.having.length + prepared.groupBy.length +
    prepared.select.length * 4 + sortingWork
  ));
  const filteredRows = applyConditions(rows, prepared.where);
  const projectedRows = projectRows(filteredRows, prepared);
  const limitedRows = projectedRows.slice(0, prepared.limit);
  const truncated = projectedRows.length > prepared.limit;

  return {
    columns: prepared.select.map((item) => ({
      key: item.key,
      label: item.label,
      type: item.type,
    })),
    rows: limitedRows,
    rowCount: projectedRows.length,
    elapsedMs: Date.now() - startedAt,
    truncated,
  };
}

export async function runSqlConsoleQuery(
  sessionUser: SessionUser,
  queryDraft: SqlConsoleQueryDraft,
): Promise<SqlConsoleQueryResult> {
  const internalDraft = toInternalSqlConsoleQueryDraft(queryDraft);
  const validation = prepareSqlConsoleQuery(sessionUser, internalDraft);
  if ("valid" in validation) {
    const publicValidation = toPublicSqlConsoleValidationResult(validation);
    throw new Error(publicValidation.errors[0] ?? "查询不合法。");
  }

  const result = await executeSqlConsoleQuery(sessionUser, validation);
  return toPublicSqlConsoleQueryResult(result);
}

export { DEFAULT_SQL_CONSOLE_LIMIT, MAX_SQL_CONSOLE_LIMIT } from "./sql-console-catalog";
