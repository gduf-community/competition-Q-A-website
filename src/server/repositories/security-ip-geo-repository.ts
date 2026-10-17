import { inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { ipGeoMapping } from "@/lib/db/schema";
import { isPublicGeoIp, normalizeValidIp } from "@/lib/security/ip-utils";
import { resolveSituationGeo } from "@/lib/security/situation-geo";
import { chooseDisplayGeo, GEO_DAY_MS, geoInteger, localGeoResult, needsGeoEnrichment, type IpGeoResult } from "@/lib/security/ip-geo";

// No in-process unbounded IP cache. Mapping failures never change authorization or audit writes.
export const ipGeoReadMetrics = { registered: 0, cached: 0, failed: 0, localReads: 0, localReadMs: 0 };

export async function registerIpGeo(input: string | null | undefined, now = new Date()) {
  const ip = normalizeValidIp(input);
  if (!ip || isDemoDataEnabled()) return;
  const db = getDb();
  const current = (await db.select().from(ipGeoMapping).where(sql`${ipGeoMapping.ip} = ${ip}::inet`).limit(1))[0];
  if (current && current.localExpiresAt > now) {
    ipGeoReadMetrics.cached++;
    // Coalesce hot-IP last_seen updates; identical requests do not rewrite JSON/version/timestamps.
    await db.execute(sql`UPDATE ip_geo_mapping SET last_seen_at = ${now}
      WHERE ip = ${ip}::inet AND last_seen_at < ${new Date(now.getTime() - 60_000)}`);
    return;
  }
  const start = performance.now();
  const parsed = localGeoResult(resolveSituationGeo({ ip }), now);
  const local = parsed.source === "unknown" && current?.localResult.country ? current.localResult : parsed;
  ipGeoReadMetrics.localReadMs += performance.now() - start;
  ipGeoReadMetrics.localReads++;
  const eligible = isPublicGeoIp(ip);
  const pending = eligible && needsGeoEnrichment(parsed, now);
  const localExpiresAt = new Date(now.getTime() + geoInteger("IP_GEO_LOCAL_TTL_DAYS", 7) * GEO_DAY_MS);
  const expiresAt = new Date(now.getTime() + geoInteger("IP_GEO_REFRESH_DAYS", 30) * GEO_DAY_MS);
  const { display, conflict, coverage } = chooseDisplayGeo(local, current?.remoteResult ?? null);
  await db.insert(ipGeoMapping).values({ ip, localResult: local, displayResult: display,
    coverage, conflict, eligible, status: eligible ? pending ? "pending_enrichment" : "local" : "excluded",
    firstSeenAt: now, lastSeenAt: now, localExpiresAt, expiresAt, nextRetryAt: pending ? now : expiresAt,
  }).onConflictDoUpdate({ target: ipGeoMapping.ip, set: {
    localResult: sql`CASE WHEN (ip_geo_mapping.local_result - 'resolvedAt') IS DISTINCT FROM (excluded.local_result - 'resolvedAt')
      THEN excluded.local_result ELSE ip_geo_mapping.local_result END`,
    displayResult: display, coverage, conflict,
    status: current?.lastCheckedAt ? current.status : eligible ? pending ? "pending_enrichment" : "local" : "excluded",
    localExpiresAt, lastSeenAt: sql`GREATEST(ip_geo_mapping.last_seen_at, excluded.last_seen_at)`,
    // Preserve the last remote attempt's deadline and an active worker's CAS lease.
    nextRetryAt: sql`CASE WHEN ip_geo_mapping.last_checked_at IS NULL THEN excluded.next_retry_at ELSE ip_geo_mapping.next_retry_at END`,
    updatedAt: now,
  }, setWhere: sql`ip_geo_mapping.local_expires_at <= ${now} AND
    (ip_geo_mapping.lease_until IS NULL OR ip_geo_mapping.lease_until <= ${now}) AND
    ip_geo_mapping.updated_at = ${current?.updatedAt ?? now}` });
  ipGeoReadMetrics.registered++;
}

export async function safeRegisterIpGeo(ip: string | null | undefined) {
  try { await registerIpGeo(ip); }
  catch { ipGeoReadMetrics.failed++; console.error("[ip-geo] mapping registration failed"); }
}

/** Batched display lookup, no MMDB reads for valid mappings; never used by proxy policy. */
export async function readIpGeoMappings(ips: (string | null | undefined)[], now = new Date()) {
  const result = new Map<string, IpGeoResult>();
  if (isDemoDataEnabled()) return result;
  const valid = [...new Set(ips.map(normalizeValidIp).filter((ip): ip is string => Boolean(ip)))];
  try {
    for (let offset = 0; offset < valid.length; offset += 500) {
      const rows = await getDb().select().from(ipGeoMapping).where(inArray(ipGeoMapping.ip, valid.slice(offset, offset + 500)));
      for (const row of rows) {
        const ip = normalizeValidIp(row.ip);
        if (ip && row.expiresAt > now) result.set(ip, row.displayResult);
      }
    }
  } catch { ipGeoReadMetrics.failed++; }
  return result;
}
