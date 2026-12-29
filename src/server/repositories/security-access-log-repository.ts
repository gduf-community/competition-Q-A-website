import { escapeLikePattern } from "@/lib/search";
import { createHash } from "node:crypto";
import { accessLog } from "@/lib/db/schema";
import type {
  AccessLogRecord,
  SituationRiskLevel,
  AccessLogInput,
  AccessLogFilter,
} from "@/lib/security/types";
import { asRecord, normalizePage, normalizePageSize, normalizeUuid } from "./security-repository-shared";
import { memoryState } from "./security-situation-shared";
import { normalizeValidIp } from "@/lib/security/ip-utils";
import { isDemoDataEnabled } from "@/lib/db/config";
import { getDb } from "@/lib/db/client";
import type { SQL } from "drizzle-orm";
import { eq, sql, gte, lte, and, desc, asc, lt } from "drizzle-orm";
import {
  calculateOverview,
  buildMapPayload,
  type SituationMetricRow,
} from "./security-situation-metrics";

const ACCESS_LOG_RETENTION_MS = 24 * 60 * 60 * 1000;

const ACCESS_LOG_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

let lastAccessLogPruneAt = 0;

function hashIp(ip: string) {
  return `sha256:${createHash("sha256").update(ip).digest("hex")}`;
}

function mapAccessLogRow(row: typeof accessLog.$inferSelect): AccessLogRecord {
  return {
    id: row.id,
    ip: row.ip,
    ipHash: row.ipHash,
    country: row.country,
    province: row.province,
    city: row.city,
    isp: row.isp,
    path: row.path,
    method: row.method,
    userAgent: row.userAgent,
    referer: row.referer,
    isGuangdong: row.isGuangdong,
    isWhitelisted: row.isWhitelisted,
    isBlocked: row.isBlocked,
    riskLevel: row.riskLevel as SituationRiskLevel,
    reason: row.reason,
    userId: row.userId,
    metadata: asRecord(row.metadataJson),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function createAccessLog(input: AccessLogInput) {
  await pruneOldAccessLogs(input.createdAt ?? new Date());
  const ip = normalizeValidIp(input.ip);
  if (!ip) {
    throw new Error("IP 不合法");
  }

  const createdAt = input.createdAt ?? new Date();
  const payload = {
    ip,
    ipHash: hashIp(ip),
    country: input.country ?? null,
    province: input.province ?? null,
    city: input.city ?? null,
    isp: input.isp ?? null,
    path: input.path ?? null,
    method: input.method ?? null,
    userAgent: input.userAgent ?? null,
    referer: input.referer ?? null,
    isGuangdong: input.isGuangdong,
    isWhitelisted: input.isWhitelisted,
    isBlocked: input.isBlocked,
    riskLevel: input.riskLevel,
    reason: input.reason ?? null,
    userId: normalizeUuid(input.userId ?? null),
    metadataJson: input.metadata ?? {},
    createdAt,
  };

  if (isDemoDataEnabled()) {
    const record: AccessLogRecord = {
      id: ++memoryState.sequence,
      ip: payload.ip,
      ipHash: payload.ipHash,
      country: payload.country,
      province: payload.province,
      city: payload.city,
      isp: payload.isp,
      path: payload.path,
      method: payload.method,
      userAgent: payload.userAgent,
      referer: payload.referer,
      isGuangdong: payload.isGuangdong,
      isWhitelisted: payload.isWhitelisted,
      isBlocked: payload.isBlocked,
      riskLevel: payload.riskLevel,
      reason: payload.reason,
      userId: payload.userId,
      metadata: payload.metadataJson as Record<string, unknown>,
      createdAt: createdAt.toISOString(),
    };
    memoryState.accessLogs.unshift(record);
    return record;
  }

  const db = getDb();
  const [row] = await db.insert(accessLog).values(payload).returning();
  return mapAccessLogRow(row);
}

export async function listSituationAccessLogs(filter: AccessLogFilter = {}) {
  await pruneOldAccessLogs();
  const page = normalizePage(filter.page, 1);
  const pageSize = normalizePageSize(filter.pageSize, 50);

  if (isDemoDataEnabled()) {
    let items = [...memoryState.accessLogs];
    const pathFilter = filter.path;
    if (filter.ip) items = items.filter((item) => item.ip === filter.ip);
    if (filter.riskLevel)
      items = items.filter((item) => item.riskLevel === filter.riskLevel);
    if (filter.isBlocked !== undefined) {
      items = items.filter((item) => item.isBlocked === filter.isBlocked);
    }
    if (pathFilter)
      items = items.filter((item) => item.path?.includes(pathFilter) ?? false);
    if (filter.from) {
      const fromTs = filter.from.getTime();
      items = items.filter(
        (item) => new Date(item.createdAt).getTime() >= fromTs,
      );
    }
    if (filter.to) {
      const toTs = filter.to.getTime();
      items = items.filter(
        (item) => new Date(item.createdAt).getTime() <= toTs,
      );
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const total = items.length;
    const start = (page - 1) * pageSize;
    return {
      total,
      page,
      pageSize,
      items: items.slice(start, start + pageSize),
    };
  }

  const db = getDb();
  const conditions: SQL[] = [];
  if (filter.ip) conditions.push(eq(accessLog.ip, filter.ip));
  if (filter.riskLevel)
    conditions.push(eq(accessLog.riskLevel, filter.riskLevel));
  if (filter.isBlocked !== undefined)
    conditions.push(eq(accessLog.isBlocked, filter.isBlocked));
  if (filter.path)
    conditions.push(sql`${accessLog.path} ILIKE ${`%${escapeLikePattern(filter.path)}%`} ESCAPE '!'`);
  if (filter.from) conditions.push(gte(accessLog.createdAt, filter.from));
  if (filter.to) conditions.push(lte(accessLog.createdAt, filter.to));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const totalRows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(accessLog)
    .where(where);
  const rows = await db
    .select()
    .from(accessLog)
    .where(where)
    .orderBy(desc(accessLog.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return {
    total: totalRows[0]?.count ?? 0,
    page,
    pageSize,
    items: rows.map(mapAccessLogRow),
  };
}

export async function listRecentSituationAccessLogs(input: {
  since?: Date;
  limit?: number;
  after?: { createdAt: string; id: number };
}) {
  await pruneOldAccessLogs();
  const since = input.since ?? new Date(Date.now() - 5 * 60 * 1000);
  const limit = normalizePageSize(input.limit, 50, 500);

  if (isDemoDataEnabled()) {
    if (input.after) {
      const cursor = input.after;
      return memoryState.accessLogs.filter(item => item.createdAt > cursor.createdAt ||
        (item.createdAt === cursor.createdAt && item.id > cursor.id))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id).slice(0, limit);
    }
    return memoryState.accessLogs
      .filter((item) => new Date(item.createdAt).getTime() >= since.getTime())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  const db = getDb();
  if (input.after) {
    const cursor = input.after;
    const rows = await db.select({ row: accessLog, timestamp: sql<string>`${accessLog.createdAt}::text` })
      .from(accessLog)
      .where(sql`(${accessLog.createdAt}, ${accessLog.id}) > (${cursor.createdAt}::timestamptz, ${cursor.id})`)
      .orderBy(asc(accessLog.createdAt), asc(accessLog.id)).limit(limit);
    // Keep PostgreSQL's sub-millisecond precision in the cursor instead of rounding through Date.
    return rows.map(({ row, timestamp }) => ({ ...mapAccessLogRow(row), createdAt: timestamp }));
  }
  const rows = await db
    .select()
    .from(accessLog)
    .where(gte(accessLog.createdAt, since))
    .orderBy(desc(accessLog.createdAt))
    .limit(limit);
  return rows.map(mapAccessLogRow);
}

async function listSituationAccessLogsInRange(input: { from: Date; to: Date }): Promise<SituationMetricRow[]> {
  await pruneOldAccessLogs(input.to);
  if (isDemoDataEnabled()) {
    return memoryState.accessLogs
      .filter((item) => {
        const ts = new Date(item.createdAt).getTime();
        return ts >= input.from.getTime() && ts <= input.to.getTime();
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  const db = getDb();
  const metadata = sql<Record<string, unknown>>`jsonb_build_object('lng', ${accessLog.metadataJson}->'lng', 'lat', ${accessLog.metadataJson}->'lat')`;
  // Buckets are relative to the same fixed now as the existing rolling trends.
  // A separate day flag keeps the East-eight midnight boundary exact inside a minute bucket.
  const slot = sql`floor((extract(epoch from ${accessLog.createdAt}) * 1000 - ${input.to.getTime()}) / 60000)`;
  const today = sql`${accessLog.createdAt} >= (date_trunc('day', ${input.to}::timestamptz at time zone 'Asia/Shanghai') at time zone 'Asia/Shanghai')`;
  const rows = await db
    .select({
      ip: accessLog.ip, country: accessLog.country, province: accessLog.province, city: accessLog.city,
      isp: accessLog.isp, metadata: metadata.as("geo_metadata"), riskLevel: accessLog.riskLevel,
      isGuangdong: accessLog.isGuangdong, isBlocked: accessLog.isBlocked, isWhitelisted: accessLog.isWhitelisted,
      slot: slot.as("time_slot"), today: today.as("is_today"), count: sql<number>`count(*)::int`,
      createdAt: sql<string>`max(${accessLog.createdAt})::text`,
    })
    .from(accessLog)
    .where(
      and(
        gte(accessLog.createdAt, input.from),
        lte(accessLog.createdAt, input.to),
      ),
    )
    .groupBy(accessLog.ip, accessLog.country, accessLog.province, accessLog.city, accessLog.isp,
      accessLog.riskLevel, accessLog.isGuangdong, accessLog.isBlocked, accessLog.isWhitelisted,
      sql`geo_metadata`, sql`time_slot`, sql`is_today`)
    .orderBy(sql`max(${accessLog.createdAt}) desc`, accessLog.ip);
  return rows.map(row => ({ ...row, createdAt: new Date(row.createdAt).toISOString(), riskLevel: row.riskLevel as SituationRiskLevel }));
}

async function readSituationSnapshot(now: Date) {
  const rows = await listSituationAccessLogsInRange({ from: new Date(now.getTime() - 24 * 60 * 60 * 1000), to: now });
  return { overview: calculateOverview(rows, now), map: buildMapPayload(rows) };
}

let pendingSnapshot: ReturnType<typeof readSituationSnapshot> | undefined;
function getSituationSnapshot(now?: Date) {
  if (now) return readSituationSnapshot(now);
  // Share only concurrent work, without introducing a stale authorization/data TTL.
  return pendingSnapshot ??= readSituationSnapshot(new Date()).finally(() => { pendingSnapshot = undefined; });
}

export async function getSituationOverview(now?: Date) {
  return (await getSituationSnapshot(now)).overview;
}

export async function getSituationMap(now?: Date) {
  return (await getSituationSnapshot(now)).map;
}

async function pruneOldAccessLogs(now = new Date()) {
  if (now.getTime() - lastAccessLogPruneAt < ACCESS_LOG_PRUNE_INTERVAL_MS) {
    return;
  }

  const cutoff = new Date(now.getTime() - ACCESS_LOG_RETENTION_MS);
  lastAccessLogPruneAt = now.getTime();

  if (isDemoDataEnabled()) {
    memoryState.accessLogs = memoryState.accessLogs.filter(
      (item) => new Date(item.createdAt).getTime() >= cutoff.getTime(),
    );
    return;
  }

  const db = getDb();
  await db.delete(accessLog).where(lt(accessLog.createdAt, cutoff));
}
