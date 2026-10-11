import { sql, type SQL } from "drizzle-orm";

import type { SessionUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { hashEmailLookup } from "@/lib/security/personal-data";
import { escapeLikePattern, normalizeSearchText, parseSearchQuery, SearchQueryError, type SearchMode as TextSearchMode } from "@/lib/search";
import { hasRole, isSuperAdminRole } from "@/lib/auth/authorization";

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
  mode?: TextSearchMode;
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

  if (Object.keys(rawFilters).some(key => !config.filterableFields.includes(key))) throw new SearchQueryError("INVALID_QUERY", "无效的后台搜索筛选。");
  return Object.entries(rawFilters)
    .filter(([, value]) => Boolean(value))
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
  mode: TextSearchMode,
) {
  return allowedFields.map((field) =>
    mode === "exact" ? sql`lower(CAST(${sql.identifier(field.dbColumn)} AS text)) = ${keyword.toLowerCase()}`
      : sql`${sql.identifier(field.dbColumn)} ILIKE ${`%${escapeLikePattern(keyword)}%`} ESCAPE '!'`,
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

  const query = parseSearchQuery(new URLSearchParams({ q: req.keyword ?? "", mode: req.mode ?? "fuzzy", page: String(req.page), pageSize: String(req.pageSize) }), { maxPageSize: 200, preserveText: true });
  const normalizedKeyword = query.q;
  const searchMode: SearchMode | "none" = normalizedKeyword ? detectSearchMode(normalizedKeyword) : "none";
  const base = buildFilterClauses(config, req.filters);
  // Scope follows only roles approved for this search target. Other global dashboard
  // roles cannot widen a secondary competition_admin assignment.
  if ((req.target === "notices" && !isSuperAdminRole(user)) || !["super_admin", "temporary_admin", "business_admin", "security_admin"].some(role => hasRole(user, role as SessionUser["role"]))) {
    const scopes = user.scopedCompetitionIds;
    if (!scopes.length) base.push(sql`FALSE`);
    else if (req.target === "questions" || req.target === "notices") {
      base.push(sql`${sql.identifier("competition_id")} IN (${sql.join(scopes.map(id => sql`${id}::uuid`), sql`, `)})`);
    } else if (req.target === "users") {
      base.push(sql`EXISTS (SELECT 1 FROM registration r WHERE r.applicant_user_id = "user".id AND r.competition_id IN (${sql.join(scopes.map(id => sql`${id}::uuid`), sql`, `)}))`);
    }
  }
  let limit = query.pageSize;
  let totalCap: number | undefined;
  let orderBy = sql`${sql.raw(config.defaultOrderBy)}, id ASC`;
  if (searchMode !== "none" && searchMode !== "general_fuzzy") {
    const exactField = checkExactFieldPermission(config, user, searchMode);
    if (!exactField) {
      const supports = config.exactFields.some(field => field.mode === searchMode);
      throw new Error(supports ? "Forbidden." : "Unsupported exact search mode for target.");
    }
    base.push(buildExactMatchWhereClause(searchMode, exactField.dbColumn, normalizedKeyword));
    // Preserve the sensitive enumeration cap across all pages, not per page.
    totalCap = exactMatchLimit(searchMode);
    limit = Math.max(0, Math.min(query.pageSize, totalCap - (query.page - 1) * query.pageSize));
  } else if (searchMode === "general_fuzzy") {
    const fields = checkFuzzyFieldPermission(config, user);
    if (!fields.length) throw new Error("Forbidden.");
    if (config.fuzzyFields.some(field => field.sensitive && hasPermission(user, field.permission))) {
      assertSensitiveLength(config, user, normalizedKeyword);
      if ((isEmailDomainProbe(normalizedKeyword) || isDomainOnlySearch(normalizedKeyword)) && !hasPermission(user, "user.search.email_fuzzy")) throw new Error("Forbidden.");
    }
    // Identity columns retain their own normalizer; ordinary text shares the core copy.
    const ordinary = normalizeSearchText(normalizedKeyword, query.mode);
    const clauses = fields.map(field => buildFuzzyConditions([field], config.fuzzyFields.find(item => item.field === field.field)?.sensitive ? normalizedKeyword : ordinary, query.mode)[0]);
    base.push(sql`(${sql.join(clauses, sql` OR `)})`);
    orderBy = sql`${buildSimilarityOrderExpr(fields, normalizedKeyword)}, ${orderBy}`;
  }
  const where = base.length ? sql.join(base.map(clause => sql`(${clause})`), sql` AND `) : sql`TRUE`;
  const selectClause = buildSelectClause(config);
  const { rows, total } = await getDb().transaction(async tx => {
    await tx.execute(sql`SET LOCAL statement_timeout = '1500ms'`);
    const counted = await tx.execute<{ count: number }>(sql`SELECT count(*)::int AS count FROM ${sql.identifier(config.table)} WHERE ${where}`);
    const count = Number(counted.rows[0]?.count ?? 0);
    const result = await tx.execute(sql`SELECT ${selectClause} FROM ${sql.identifier(config.table)} WHERE ${where}
      ORDER BY ${orderBy} LIMIT ${limit} OFFSET ${(query.page - 1) * query.pageSize}`);
    return { rows: result.rows as Record<string, unknown>[], total: totalCap === undefined ? count : Math.min(count, totalCap) };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });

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
