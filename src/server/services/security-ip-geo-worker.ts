import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import { isPublicGeoIp, normalizeValidIp } from "@/lib/security/ip-utils";
import { resolveSituationGeo } from "@/lib/security/situation-geo";
import { chooseDisplayGeo, GEO_DAY_MS, geoInteger, localGeoResult, needsGeoEnrichment, normalizeTencentGeo, type IpGeoResult } from "@/lib/security/ip-geo";

type GeoRow = { ip: string; local_result: IpGeoResult; remote_result: IpGeoResult | null; attempts: number };
type Failure = "timeout" | "network" | "rate_limit" | "quota" | "key" | "upstream" | "invalid_response";

async function queryTencent(ip: string, key: string, timeout: number, fetcher: typeof fetch) {
  const url = new URL("https://apis.map.qq.com/ws/location/v1/ip");
  url.searchParams.set("ip", ip); url.searchParams.set("key", key);
  const signal = AbortSignal.timeout(timeout);
  try {
    const response = await fetcher(url, { signal, redirect: "error", cache: "no-store" });
    const fail = async (error: Failure) => {
      await response.body?.cancel();
      return { error, remote: null, retryAfter: response.headers.get("retry-after") };
    };
    if (response.status === 429) return fail("rate_limit");
    if ([401, 403].includes(response.status)) return fail("key");
    if (!response.ok) return fail("upstream");
    const reader = response.body?.getReader();
    if (!reader) return { error: "invalid_response" as const, remote: null };
    const chunks: Uint8Array[] = []; let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 32_768) { await reader.cancel(); return { error: "invalid_response" as const, remote: null }; }
      chunks.push(value);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { return { error: "invalid_response" as const, remote: null }; }
    if (!body || typeof body !== "object") return { error: "invalid_response" as const, remote: null };
    if (body.status === 120) return { error: "rate_limit" as const, remote: null };
    if (body.status === 121) return { error: "quota" as const, remote: null };
    if ([110, 111, 112, 113, 190, 199, 301, 311].includes(body.status)) return { error: "key" as const, remote: null };
    if ([347, 375, 382].includes(body.status)) return { remote: null, error: null };
    if (body.status !== 0) return { error: "upstream" as const, remote: null };
    if (normalizeValidIp(body.result?.ip) !== ip) return { error: "invalid_response" as const, remote: null };
    return { remote: normalizeTencentGeo(body), error: null };
  } catch {
    return { remote: null, error: signal.aborted ? "timeout" as const : "network" as const };
  }
}

/** One bounded run. The private scheduler invokes this weekly; no application timer/HTTP route. */
export async function runIpGeoWorker(pool: Pool, options: { fetcher?: typeof fetch; maintenanceOnly?: boolean } = {}) {
  const summary = { state: "disabled", claimed: 0, calls: 0, enriched: 0, checked: 0, conflicts: 0, leaseLost: 0,
    failed: 0, deleted: 0, errors: {} as Record<string, number> };
  if (!options.maintenanceOnly && (process.env.IP_GEO_WORKER_ENABLED !== "true" ||
      process.env.IP_GEO_TENCENT_TERMS_CONFIRMED !== "true" || !process.env.TENCENT_MAP_KEY?.trim())) return summary;
  const budget = geoInteger("IP_GEO_DAILY_BUDGET", 100, 0, 100_000);
  const qps = geoInteger("IP_GEO_QPS", 1, 1, 10);
  const timeout = geoInteger("IP_GEO_TIMEOUT_MS", 5000, 100, 30_000);
  const batch = geoInteger("IP_GEO_BATCH_SIZE", 100, 1, 10_000);
  const retention = geoInteger("IP_GEO_RETENTION_DAYS", 90);
  const refresh = geoInteger("IP_GEO_REFRESH_DAYS", 30) * GEO_DAY_MS;
  const localTtl = geoInteger("IP_GEO_LOCAL_TTL_DAYS", 7) * GEO_DAY_MS;
  const client = await pool.connect();
  let locked = false;
  try {
    // Session lock spans network I/O without holding a transaction or row lock.
    // Global concurrency is deliberately fixed at one, including across replicas.
    locked = (await client.query("SELECT pg_try_advisory_lock(123, 47831) AS locked")).rows[0].locked;
    if (!locked) return { ...summary, state: "already_running" };
    summary.deleted = (await client.query(`DELETE FROM ip_geo_mapping
      WHERE last_seen_at < now() - $1 * interval '1 day' AND (lease_until IS NULL OR lease_until <= now())`, [retention])).rowCount ?? 0;
    await client.query("DELETE FROM ip_geo_daily_budget WHERE day < (now() AT TIME ZONE 'Asia/Shanghai')::date - $1::int", [retention]);
    summary.state = options.maintenanceOnly ? "maintenance" : "complete";
    for (let index = 0; !options.maintenanceOnly && index < batch; index++) {
      const token = randomUUID();
      const claim = await client.query<GeoRow>(`WITH candidate AS (
        SELECT ip FROM ip_geo_mapping WHERE eligible AND next_retry_at <= now()
          AND (lease_until IS NULL OR lease_until <= now())
          AND last_seen_at >= now() - $1 * interval '1 day'
        ORDER BY next_retry_at, ip FOR UPDATE SKIP LOCKED LIMIT 1
      ) UPDATE ip_geo_mapping m SET lease_token=$2, lease_until=now() + interval '2 minutes'
        FROM candidate c WHERE m.ip=c.ip RETURNING host(m.ip) AS ip, m.local_result, m.remote_result, m.attempts`, [retention, token]);
      const row = claim.rows[0];
      if (!row) break;
      summary.claimed++;
      if (!isPublicGeoIp(row.ip)) {
        await client.query("UPDATE ip_geo_mapping SET eligible=false, status='excluded', lease_token=NULL, lease_until=NULL WHERE ip=$1::inet AND lease_token=$2", [row.ip, token]);
        continue;
      }
      const freshLocal = localGeoResult(resolveSituationGeo({ ip: row.ip }));
      const needsRemote = needsGeoEnrichment(freshLocal);
      const local = freshLocal.source === "unknown" && row.local_result.country ? row.local_result : freshLocal;
      let remote = row.remote_result;
      let error: Failure | null = null;
      let retryAfter: string | null | undefined;
      if (needsRemote) {
        const slot = await reserveCall(client, budget, qps);
        if (!slot) {
          await client.query(`UPDATE ip_geo_mapping SET next_retry_at=GREATEST(now() + interval '1 hour',
            COALESCE((SELECT stop_until FROM ip_geo_daily_budget WHERE day=(now() AT TIME ZONE 'Asia/Shanghai')::date),
              ((now() AT TIME ZONE 'Asia/Shanghai')::date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')),
            lease_token=NULL, lease_until=NULL WHERE ip=$1::inet AND lease_token=$2`, [row.ip, token]);
          summary.state = "budget_or_cooldown"; break;
        }
        const wait = Math.max(0, slot.getTime() - Date.now());
        if (wait) await delay(wait);
        await client.query("UPDATE ip_geo_mapping SET attempts=attempts+1 WHERE ip=$1::inet AND lease_token=$2", [row.ip, token]);
        summary.calls++;
        const response = await queryTencent(row.ip, process.env.TENCENT_MAP_KEY!.trim(), timeout, options.fetcher ?? fetch);
        error = response.error; retryAfter = "retryAfter" in response ? response.retryAfter : undefined;
        if (response.remote) remote = response.remote;
      }
      const now = new Date();
      const backoff = Math.min(7 * GEO_DAY_MS, 3_600_000 * 2 ** Math.min(row.attempts, 8));
      const next = new Date(now.getTime() + (error ? backoff : refresh));
      if (error) {
        summary.failed++; summary.errors[error] = (summary.errors[error] ?? 0) + 1;
        if (["key", "quota", "rate_limit"].includes(error)) {
          const seconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : 0;
          const retryDate = retryAfter ? Date.parse(retryAfter) : NaN;
          const until = new Date(now.getTime() + Math.max(3_600_000, Math.min(GEO_DAY_MS,
            seconds ? seconds * 1000 : Number.isFinite(retryDate) ? retryDate - now.getTime() : 0)));
          await client.query(`UPDATE ip_geo_daily_budget SET stop_until=CASE WHEN $1='rate_limit' THEN $2
            ELSE ((day + 1)::timestamp AT TIME ZONE 'Asia/Shanghai') END, last_error=$1
            WHERE day=(now() AT TIME ZONE 'Asia/Shanghai')::date`, [error, until]);
        }
      }
      const selected = chooseDisplayGeo(local, remote);
      const status = error ? "failed" : !needsRemote ? "local" :
        selected.display !== local ? "enriched" : "checked";
      const saved = await client.query(`UPDATE ip_geo_mapping SET
        local_result=CASE WHEN local_result-'resolvedAt' IS DISTINCT FROM $3::jsonb-'resolvedAt' THEN $3::jsonb ELSE local_result END,
        remote_result=CASE WHEN remote_result-'resolvedAt' IS DISTINCT FROM $4::jsonb-'resolvedAt' THEN $4::jsonb ELSE remote_result END,
        display_result=CASE WHEN display_result-'resolvedAt' IS DISTINCT FROM $5::jsonb-'resolvedAt' THEN $5::jsonb ELSE display_result END,
        coverage=$6, conflict=$7, status=$8, last_error=$9::text, last_checked_at=$10, next_retry_at=$11,
        local_expires_at=$12, expires_at=CASE WHEN $9::text IS NULL THEN $11 ELSE expires_at END,
        lease_token=NULL, lease_until=NULL, updated_at=$10
        WHERE ip=$1::inet AND lease_token=$2 AND lease_until > now()`,
      [row.ip, token, JSON.stringify(local), remote ? JSON.stringify(remote) : null,
        JSON.stringify(selected.display), selected.coverage, selected.conflict, status, error, now, next, new Date(now.getTime() + localTtl)]);
      if (!saved.rowCount) { summary.leaseLost++; continue; }
      if (selected.conflict) summary.conflicts++;
      if (status === "enriched") summary.enriched++; else if (!error) summary.checked++;
      if (error && ["key", "quota", "rate_limit"].includes(error)) { summary.state = error; break; }
    }
    const counts = (await client.query(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE first_seen_at >= (now() AT TIME ZONE 'Asia/Shanghai')::date AT TIME ZONE 'Asia/Shanghai')::int AS new_today,
      count(*) FILTER (WHERE status='pending_enrichment')::int AS pending,
      count(*) FILTER (WHERE status='enriched')::int AS enriched,
      count(*) FILTER (WHERE conflict)::int AS conflicts,
      count(*) FILTER (WHERE status='failed')::int AS failed,
      count(*) FILTER (WHERE eligible AND next_retry_at<=now())::int AS backlog,
      count(*) FILTER (WHERE attempts>1)::int AS retried FROM ip_geo_mapping`)).rows[0];
    const daily = (await client.query("SELECT calls FROM ip_geo_daily_budget WHERE day=(now() AT TIME ZONE 'Asia/Shanghai')::date")).rows[0]?.calls ?? 0;
    return { ...summary, counts, dailyCalls: daily, dailyBudget: budget, remaining: Math.max(0, budget - daily), memory: process.memoryUsage() };
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock(123, 47831)").catch(() => undefined);
    client.release();
  }
}

async function reserveCall(client: PoolClient, budget: number, qps: number): Promise<Date | null> {
  await client.query(`INSERT INTO ip_geo_daily_budget(day, next_call_at)
    SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date, max(next_call_at)
    FROM ip_geo_daily_budget WHERE day >= (now() AT TIME ZONE 'Asia/Shanghai')::date - 1
    ON CONFLICT DO NOTHING`);
  const result = await client.query(`UPDATE ip_geo_daily_budget SET calls=calls+1,
    next_call_at=GREATEST(COALESCE(next_call_at, now()), now()) + $2 * interval '1 millisecond'
    WHERE day=(now() AT TIME ZONE 'Asia/Shanghai')::date AND calls < $1
      AND (stop_until IS NULL OR stop_until <= now())
    RETURNING next_call_at - $2 * interval '1 millisecond' AS slot`, [budget, Math.ceil(1000 / qps)]);
  return result.rows[0]?.slot ?? null;
}
