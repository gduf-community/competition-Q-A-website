import { sql, type SQL } from "drizzle-orm";
import { normalizeSearchText, type SearchQuery } from "@/lib/search";

export class SearchServiceError extends Error {
  constructor(public code: "SEARCH_NOT_READY" | "SEARCH_TIMEOUT", message: string) { super(message); }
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

/** Fields/weights are static domain code, never HTTP input. Uses literal position, not patterns. */
export function searchScoreSQL(column: SQL, query: SearchQuery, fields: readonly { key: string; weight: number }[]) {
  if (!query.q) return sql<number>`CAST(0 AS integer)`;
  const scores = fields.map(field => {
    const text = sql`(COALESCE(${column} #>> ARRAY['fields', ${field.key}, ${query.mode}], '') COLLATE "C")`;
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
