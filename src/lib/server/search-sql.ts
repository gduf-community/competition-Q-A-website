import { sql, type SQL } from "drizzle-orm";
import { normalizeSearchText, type SearchQuery } from "@/lib/search";
import { SearchQueryError } from "@/lib/search";
import { parseBoundedRegex, REGEX_LIMITS } from "@/lib/search-regex";
import { getDb, type Database } from "@/lib/db/client";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import { resolveClientIp } from "@/lib/security/security-event";

export class SearchServiceError extends Error {
  constructor(public code: "SEARCH_NOT_READY" | "SEARCH_TIMEOUT" | "REGEX_TIMEOUT" | "REGEX_CAPACITY_EXCEEDED", message: string) { super(message); }
}

export const isPublicRegexEnabled = () => process.env.SEARCH_REGEX_ENABLED === "true";
export async function enforcePublicRegexRate(request: Request, query: SearchQuery) {
  if (query.mode === "regex") await enforceRateLimit({ namespace: "search:regex", key: resolveClientIp(request) ?? "unknown", limit: 20, windowMs: 60_000, message: "正则搜索过于频繁，请稍后重试。" });
}
let activeRegex = 0;
/** No waiting queue; at most two regex requests in this runtime, ordinary work keeps pool capacity. */
export async function withPublicSearch<T>(query: SearchQuery, work: () => Promise<T>): Promise<T> {
  if (query.mode !== "regex") return work();
  if (!isPublicRegexEnabled()) throw new SearchQueryError("UNSUPPORTED_SEARCH_MODE", "当前入口未启用正则搜索。");
  getDb();
  const pool = (globalThis as typeof globalThis & { __competitionPool?: { waitingCount: number; totalCount: number; idleCount: number; options: { max: number } } }).__competitionPool!;
  if (activeRegex >= 2 || pool.waitingCount || pool.totalCount - pool.idleCount > pool.options.max - 3) throw new SearchServiceError("REGEX_CAPACITY_EXCEEDED", "正则搜索繁忙，请稍后重试。");
  activeRegex++;
  try { return await work(); } catch (error) {
    if (isSearchTimeout(error)) throw new SearchServiceError("REGEX_TIMEOUT", "正则搜索超时，请缩小条件后重试。");
    throw error;
  } finally { activeRegex--; }
}

/** Deadline covers the transaction statements; pool connection establishment has its separate configured bound. */
export function searchDeadline(tx: Pick<Database, "execute">, query: SearchQuery) {
  const expires = Date.now() + 1500;
  let configured = false;
  return async () => {
    if (query.mode !== "regex" && configured) return;
    const remaining = query.mode === "regex" ? Math.min(500, expires - Date.now()) : 1500;
    if (remaining <= 0) throw new SearchServiceError("REGEX_TIMEOUT", "正则搜索超时，请缩小条件后重试。");
    await tx.execute(sql`SELECT set_config('statement_timeout', ${String(remaining) + "ms"}, true)`);
    configured = true;
  };
}

/** Checks the complete authorized set, before matching. Rejects over-budget data, never truncates totals. */
export async function assertRegexDataBudget(tx: Pick<Database, "execute">, query: SearchQuery, table: SQL, where: SQL, columns: readonly SQL[]) {
  if (query.mode !== "regex") return;
  const bytes = sql.join(columns.map(column => sql`octet_length(${column})`), sql` + `);
  const lengths = sql.join(columns.map(column => sql`char_length(${column})`), sql`, `);
  const result = await tx.execute<{ rows: string; bytes: string; points: number }>(sql`SELECT count(*) AS rows, COALESCE(sum(${bytes}),0) AS bytes, COALESCE(max(GREATEST(${lengths})),0) AS points FROM ${table} WHERE ${where}`);
  const row = result.rows[0];
  if (Number(row.rows) > REGEX_LIMITS.rows || Number(row.bytes) > REGEX_LIMITS.textBytes || row.points > REGEX_LIMITS.fieldPoints) throw new SearchServiceError("REGEX_CAPACITY_EXCEEDED", "当前范围超过正则数据上限，请缩小条件。");
}

export function isSearchTimeout(error: unknown) {
  let current = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    if ("code" in current && current.code === "57014") return true;
    current = "cause" in current ? current.cause : null;
  }
  return false;
}

/** Stored search copies use exactly the same JS Unicode rules as the browser. */
export function makeSearchProjection(fields: Record<string, string>) {
  return { version: 1, fields: Object.fromEntries(Object.entries(fields).map(([key, source]) => [key, {
    source, exact: normalizeSearchText(source, "exact"), fuzzy: normalizeSearchText(source, "fuzzy"),
  }])) };
}

function searchTextSQL(column: SQL, key: string, mode: SearchQuery["mode"]) {
  if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key)) throw new Error("Invalid static search field.");
  const path = sql.raw(`ARRAY['fields', '${key}', '${mode === "regex" ? "source" : mode}']`);
  return sql`(COALESCE(${column} #>> ${path}, '') COLLATE "C")`;
}

/** Exactly the positive-score set, with no candidate cap. Indexes target these normalized expressions. */
export function searchCandidatesSQL(column: SQL, query: SearchQuery, fields: readonly { key: string; weight: number }[]) {
  if (!query.q) return sql`true`;
  if (query.mode === "regex") return sql`${searchScoreSQL(column, query, fields)} > 0`;
  const tokens = [...new Set(query.q.split(" ").filter(Boolean))];
  const matches = fields.map(field => {
    const text = searchTextSQL(column, field.key, query.mode);
    if (query.mode === "exact") return sql`(md5(${text}) = md5(${query.q}) AND ${text} = ${query.q})`;
    return sql`(${sql.join(tokens.map(token => sql`${text} LIKE ${"%" + token.replace(/[\\%_]/g, "\\$&") + "%"} ESCAPE '\\'`), sql` OR `)})`;
  });
  return sql`(${sql.join(matches, sql` OR `)})`;
}

/** Fields/weights are static domain code, never HTTP input. Uses literal position, not patterns. */
export function searchScoreSQL(column: SQL, query: SearchQuery, fields: readonly { key: string; weight: number }[]) {
  if (!query.q) return sql<number>`CAST(0 AS integer)`;
  const scores = fields.map(field => {
    const text = searchTextSQL(column, field.key, query.mode);
    if (query.mode === "regex") return sql`(CASE WHEN regexp_like(${text}, ${parseBoundedRegex(query.q).postgres}, 's') THEN 100 ELSE 0 END) * ${field.weight}`;
    const equality = sql`${text} = ${query.q}`;
    if (query.mode === "exact") return sql`(CASE WHEN ${equality} THEN 100 ELSE 0 END) * ${field.weight}`;
    const tokens = [...new Set(query.q.split(" ").filter(Boolean))].map(token => sql`position(${token} in ${text}) > 0`);
    return sql`(CASE WHEN ${equality} THEN 100
      WHEN left(${text}, length(${query.q})) = ${query.q} THEN 80
      WHEN position(${query.q} in ${text}) > 0 THEN 60
      WHEN ${sql.join(tokens, sql` AND `)} THEN 40
      WHEN ${sql.join(tokens, sql` OR `)} THEN 20 ELSE 0 END) * ${field.weight}`;
  });
  return sql<number>`GREATEST(${sql.join(scores, sql`, `)})`;
}
