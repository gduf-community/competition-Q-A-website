import { sql, type SQL } from "drizzle-orm";

import type { SessionUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { hashEmailLookup } from "@/lib/security/personal-data";

import {
  assertAllowedTarget,
  assertTargetAccess,
  canViewFieldMasked,
  canViewFieldPlain,
  checkExactFieldPermission,
  checkFuzzyFieldPermission,
  hasPermission,
} from "./config";
import type { SearchTargetConfig } from "./config";
import { maskEmail, maskKeyword, maskPhone, maskStudentNo } from "./mask";
import { logSearch } from "./search-log";
import type { SearchLogEntry } from "./search-log";
import {
  detectSearchMode,
  hashKeyword,
  isDomainOnlySearch,
  isEmailDomainProbe,
} from "./utils";
import type { SearchMode } from "./utils";

export interface SearchRequest {
  target: string;
  keyword?: string;
  page: number;
  pageSize: number;
  filters?: Record<string, string>;
}

export interface SearchResult {
  target: string;
  keywordType: SearchMode | "none";
  data: Record<string, unknown>[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
  };
}

function buildFilterClauses(
  config: SearchTargetConfig,
  rawFilters?: Record<string, string>,
): SQL[] {
  if (!rawFilters) {
    return [];
  }

  return Object.entries(rawFilters)
    .filter(([key, value]) => Boolean(value) && config.filterableFields.includes(key))
    .map(([key, value]) => sql`${sql.identifier(key)} = ${value}`);
}

function buildSelectClause(config: SearchTargetConfig) {
  return sql.join(
    config.selectFields.map((field) => sql.identifier(field)),
    sql`, `,
  );
}

function buildFuzzyConditions(
  allowedFields: Array<{ field: string; dbColumn: string }>,
  keyword: string,
) {
  return allowedFields.map((field) =>
    sql`${sql.identifier(field.dbColumn)} ILIKE ${`%${keyword}%`}`,
  );
}

function buildSimilarityOrderExpr(
  allowedFields: Array<{ field: string; dbColumn: string }>,
  keyword: string,
) {
  const parts = allowedFields.map((field) =>
    sql`similarity(${sql.identifier(field.dbColumn)}, ${keyword})`,
  );

  if (parts.length === 1) {
    return sql`${parts[0]} DESC`;
  }

  return sql`GREATEST(${sql.join(parts, sql`, `)}) DESC`;
}

function buildExactMatchWhereClause(
  mode: SearchMode,
  dbColumn: string,
  keyword: string,
) {
  const column = sql.identifier(dbColumn);

  switch (mode) {
    case "email_exact":
      if (dbColumn === "email_hash") {
        return sql`(${column} = ${hashEmailLookup(keyword)} OR lower(CAST(${sql.identifier("email")} AS text)) = ${keyword.toLowerCase()})`;
      }
      return sql`lower(CAST(${column} AS text)) = ${keyword.toLowerCase()}`;
    case "phone_exact":
    case "id_exact":
    case "ip_exact":
      return sql`CAST(${column} AS text) = ${keyword}`;
    default:
      throw new Error("Unsupported exact search mode for target.");
  }
}

function exactMatchLimit(mode: SearchMode) {
  return mode === "id_exact" ? 1 : 20;
}

function assertSensitiveLength(config: SearchTargetConfig, user: SessionUser, keyword: string) {
  const minLength = config.fuzzyFields
    .filter((field) => field.sensitive && hasPermission(user, field.permission))
    .reduce((max, field) => Math.max(max, field.minLength ?? 0), 0);

  if (keyword.length < minLength) {
    throw new Error(
      `Sensitive fuzzy search requires at least ${minLength} characters.`,
    );
  }
}

function serializeRow(
  row: Record<string, unknown>,
  target: string,
  user: SessionUser,
): Record<string, unknown> {
  if (target !== "users") {
    return { ...row };
  }

  const result: Record<string, unknown> = {};
  const forbidden = new Set([
    "password_hash",
    "email_hash",
    "email_ciphertext",
    "phone_hash",
    "phone_ciphertext",
    "student_no_hash",
    "student_no_ciphertext",
  ]);

  for (const [key, value] of Object.entries(row)) {
    if (forbidden.has(key)) {
      continue;
    }

    if (key === "email") {
      if (canViewFieldPlain(user, "email")) {
        result[key] = value;
      } else if (canViewFieldMasked(user, "email")) {
        result[key] = maskEmail(value as string | null);
      } else {
        result[key] = null;
      }
      continue;
    }

    if (key === "phone") {
      if (canViewFieldPlain(user, "phone")) {
        result[key] = value;
      } else if (canViewFieldMasked(user, "phone")) {
        result[key] = maskPhone(value as string | null);
      } else {
        result[key] = null;
      }
      continue;
    }

    if (key === "student_no") {
      result[key] = canViewFieldPlain(user, "student_no")
        ? value
        : maskStudentNo(value as string | null);
      continue;
    }

    result[key] = value;
  }

  return result;
}

function buildRiskLevel(searchMode: SearchMode | "none", total: number) {
  if (searchMode !== "none" && searchMode !== "id_exact" && total > 100) {
    return "high";
  }
  return "low";
}

export async function search(
  req: SearchRequest,
  user: SessionUser,
  meta?: { ip?: string; userAgent?: string },
): Promise<SearchResult> {
  const config = assertAllowedTarget(req.target);
  assertTargetAccess(config, user);

  const db = getDb();
  const normalizedKeyword = req.keyword?.trim() ?? "";
  const searchMode: SearchMode | "none" =
    normalizedKeyword.length > 0 ? detectSearchMode(normalizedKeyword) : "none";
  const offset = (req.page - 1) * req.pageSize;
  const selectClause = buildSelectClause(config);

  async function countWithWhere(whereClause: SQL) {
    const result = await db.execute<{ count: number }>(
      sql`
        SELECT count(*)::int AS count
        FROM ${sql.identifier(config.table)}
        WHERE ${whereClause}
      `,
    );
    return Number(result.rows?.[0]?.count ?? 0);
  }

  async function selectWithWhere(whereClause: SQL, orderBy?: SQL, limit = req.pageSize) {
    const orderClause = orderBy ?? sql`${sql.raw(config.defaultOrderBy)}`;
    const result = await db.execute(
      sql`
        SELECT ${selectClause}
        FROM ${sql.identifier(config.table)}
        WHERE ${whereClause}
        ORDER BY ${orderClause}
        LIMIT ${limit} OFFSET ${offset}
      `,
    );
    return result.rows as Record<string, unknown>[];
  }

  let rows: Record<string, unknown>[] = [];
  let total = 0;

  if (searchMode === "none") {
    const filterClauses = buildFilterClauses(config, req.filters);

    if (filterClauses.length > 0) {
      const whereClause = sql.join(filterClauses, sql` AND `);
      total = await countWithWhere(whereClause);
      rows = await selectWithWhere(whereClause);
    } else {
      const countResult = await db.execute<{ count: number }>(
        sql`SELECT count(*)::int AS count FROM ${sql.identifier(config.table)}`,
      );
      total = Number(countResult.rows?.[0]?.count ?? 0);

      const dataResult = await db.execute(
        sql`
          SELECT ${selectClause}
          FROM ${sql.identifier(config.table)}
          ORDER BY ${sql.raw(config.defaultOrderBy)}
          LIMIT ${req.pageSize} OFFSET ${offset}
        `,
      );
      rows = dataResult.rows as Record<string, unknown>[];
    }
  } else if (
    searchMode === "id_exact" ||
    searchMode === "email_exact" ||
    searchMode === "phone_exact" ||
    searchMode === "ip_exact"
  ) {
    const exactField = checkExactFieldPermission(config, user, searchMode);
    if (!exactField) {
      const supportsMode = config.exactFields.some((field) => field.mode === searchMode);
      throw new Error(supportsMode ? "Forbidden." : "Unsupported exact search mode for target.");
    }

    const whereClause = buildExactMatchWhereClause(
      searchMode,
      exactField.dbColumn,
      normalizedKeyword,
    );

    rows = await selectWithWhere(
      whereClause,
      sql`${sql.raw(config.defaultOrderBy)}`,
      exactMatchLimit(searchMode),
    );
    total = rows.length;
  } else {
    const allowedFields = checkFuzzyFieldPermission(config, user);
    if (allowedFields.length === 0) {
      throw new Error("Forbidden.");
    }

    const hasSensitiveFuzzy = config.fuzzyFields.some(
      (field) => field.sensitive && hasPermission(user, field.permission),
    );

    if (hasSensitiveFuzzy) {
      assertSensitiveLength(config, user, normalizedKeyword);
      if (
        (isEmailDomainProbe(normalizedKeyword) || isDomainOnlySearch(normalizedKeyword)) &&
        !["super_admin", "temporary_admin"].includes(user.role)
      ) {
        throw new Error("Forbidden.");
      }
    }

    const fuzzyClauses = buildFuzzyConditions(allowedFields, normalizedKeyword);
    const filterClauses = buildFilterClauses(config, req.filters);

    let whereClause: SQL;
    if (fuzzyClauses.length > 0 && filterClauses.length > 0) {
      whereClause = sql`
        (${sql.join(fuzzyClauses, sql` OR `)})
        AND ${sql.join(filterClauses, sql` AND `)}
      `;
    } else if (fuzzyClauses.length > 0) {
      whereClause = sql.join(fuzzyClauses, sql` OR `);
    } else if (filterClauses.length > 0) {
      whereClause = sql.join(filterClauses, sql` AND `);
    } else {
      whereClause = sql`1 = 1`;
    }

    total = await countWithWhere(whereClause);
    const orderBy = sql`
      ${buildSimilarityOrderExpr(allowedFields, normalizedKeyword)},
      ${sql.raw(config.defaultOrderBy)}
    `;
    rows = await selectWithWhere(whereClause, orderBy);
  }

  const riskLevel = buildRiskLevel(searchMode, total);
  const data = rows.map((row) => serializeRow(row, req.target, user));

  if (user.id) {
    const logEntry: SearchLogEntry = {
      adminUserId: user.id,
      target: req.target,
      keywordType: searchMode !== "none" ? searchMode : null,
      keywordMasked: searchMode !== "none" ? maskKeyword(normalizedKeyword, searchMode) : null,
      keywordHash: searchMode !== "none" ? hashKeyword(normalizedKeyword) : null,
      filters: req.filters,
      resultCount: total,
      searchMode: searchMode !== "none" ? searchMode : null,
      riskLevel,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    };
    await logSearch(logEntry);
  }

  return {
    target: req.target,
    keywordType: searchMode,
    data,
    pagination: {
      page: req.page,
      pageSize: req.pageSize,
      total,
    },
  };
}
