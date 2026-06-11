import { sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";

export interface SearchLogEntry {
  adminUserId: string;
  target: string;
  keywordType?: string | null;
  keywordMasked?: string | null;
  keywordHash?: string | null;
  filters?: Record<string, unknown>;
  resultCount: number;
  searchMode?: string | null;
  riskLevel?: string;
  ip?: string | null;
  userAgent?: string | null;
}

export async function logSearch(entry: SearchLogEntry): Promise<void> {
  if (!isDatabaseConfigured()) {
    return;
  }

  try {
    const db = getDb();
    const filtersJson = JSON.stringify(entry.filters ?? {});

    await db.execute(sql`
      INSERT INTO admin_search_log (
        admin_user_id,
        target,
        keyword_type,
        keyword_masked,
        keyword_hash,
        filters,
        result_count,
        search_mode,
        risk_level,
        ip,
        user_agent
      ) VALUES (
        ${entry.adminUserId}::uuid,
        ${entry.target},
        ${entry.keywordType ?? null},
        ${entry.keywordMasked ?? null},
        ${entry.keywordHash ?? null},
        ${filtersJson}::jsonb,
        ${entry.resultCount},
        ${entry.searchMode ?? null},
        ${entry.riskLevel ?? "low"},
        ${entry.ip ?? null},
        ${entry.userAgent ?? null}
      )
    `);
  } catch (error) {
    console.error("[admin-search] write search log failed:", error);
  }
}
