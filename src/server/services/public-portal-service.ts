import { unstable_cache } from "next/cache";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { assertDatabaseUrl, isDemoDataEnabled } from "@/lib/db/config";

type PublicResource = "homepage" | "competitions" | "hall-of-fame" | "hall-of-fame-names" | "hall-of-fame-level" | "clubs";

/** Current publication metadata only: session/identity/permissions are never cache inputs. */
export async function getPublicPortalGeneration(resource: PublicResource) {
  if (isDemoDataEnabled()) return "demo";
  // The two MAX lookups use partial ordered indexes. Crossing a deadline invalidates
  // the key even without a write; no complete public objects enter this query.
  const boundary = ["homepage", "competitions"].includes(resource) ? sql`concat(
    (SELECT max(registration_end_at) FROM competition WHERE status NOT IN ('draft','archived') AND registration_end_at <= CURRENT_TIMESTAMP), ':',
    (SELECT max(event_end_at) FROM competition WHERE status NOT IN ('draft','archived') AND event_end_at <= CURRENT_TIMESTAMP))` : sql`''`;
  const result = await getDb().execute<{generation: string}>(sql`SELECT concat(revision::text, ':', ${boundary}) AS generation
    FROM public_portal_generation WHERE resource='public'`);
  if (!result.rows[0]) throw new Error("Public version unavailable.");
  return result.rows[0].generation;
}

/** Call only with a validated public query and public DTO loader. Audit stays outside this cache. */
export async function getCachedPublicPortalResource<T>(resource: PublicResource, query: object, load: () => Promise<T>): Promise<T> {
  if (isDemoDataEnabled()) return load();
  // Independent databases can have identical revision counters while sharing
  // the same build cache. Keep connection credentials out of cache key parts.
  const namespace = createHash("sha256").update(assertDatabaseUrl()).digest("hex");
  for (let attempt=0; attempt<2; attempt++) {
    const generation=await getPublicPortalGeneration(resource);
    // The old homepage and directory caches may contain administrator-only text.
    const version = resource === "homepage" || resource === "hall-of-fame" ? "public-api-v5" : "public-api-v4";
    const data=await unstable_cache(load, [version, namespace, resource, generation, JSON.stringify(query)], {revalidate:60})();
    // 读取期间也可能发生隐藏或隐私设置变更，返回前再确认内容版本。
    if (generation === await getPublicPortalGeneration(resource)) return data;
  }
  throw new Error("Public content changed during read.");
}
