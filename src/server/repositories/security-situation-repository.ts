import { createHash } from "node:crypto";

import { and, desc, eq, gte, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { accessLog, accessPolicy, ipWhitelist } from "@/lib/db/schema";
import { cidrContainsIp, normalizeCidrInput, normalizeIp } from "@/lib/security/ip-utils";
import {
  hydrateSituationGeoSnapshot,
  isGuangdongRegion,
  resolveGeoCenter,
} from "@/lib/security/situation-geo";

const POLICY_TYPE = "regional_access_control";
const WHITELIST_CACHE_TTL_MS = 30_000;
const EAST_EIGHT_TIMEZONE = "Asia/Shanghai";
const ACCESS_LOG_RETENTION_MS = 24 * 60 * 60 * 1000;
const ACCESS_LOG_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

export type SituationRiskLevel = "low" | "medium" | "high" | "critical";

export interface AccessPolicyConfig {
  allowProvinces: string[];
  allowWhitelist: boolean;
  blockUnknownRegion: boolean;
  adminBypass: boolean;
  allowLocalhost: boolean;
}

export interface AccessPolicyRecord {
  id: number;
  name: string;
  policyType: string;
  enabled: boolean;
  config: AccessPolicyConfig;
  createdAt: string;
  updatedAt: string;
}

export interface AccessLogInput {
  ip: string;
  country?: string | null;
  province?: string | null;
  city?: string | null;
  isp?: string | null;
  path?: string | null;
  method?: string | null;
  userAgent?: string | null;
  referer?: string | null;
  isGuangdong: boolean;
  isWhitelisted: boolean;
  isBlocked: boolean;
  riskLevel: SituationRiskLevel;
  reason?: string | null;
  userId?: string | null;
  metadata?: Record<string, unknown>;
  createdAt?: Date;
}

export interface AccessLogRecord {
  id: number;
  ip: string;
  ipHash: string | null;
  country: string | null;
  province: string | null;
  city: string | null;
  isp: string | null;
  path: string | null;
  method: string | null;
  userAgent: string | null;
  referer: string | null;
  isGuangdong: boolean;
  isWhitelisted: boolean;
  isBlocked: boolean;
  riskLevel: SituationRiskLevel;
  reason: string | null;
  userId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AccessLogFilter {
  from?: Date;
  to?: Date;
  ip?: string;
  riskLevel?: SituationRiskLevel;
  isBlocked?: boolean;
  path?: string;
  page?: number;
  pageSize?: number;
}

export interface SituationTrendPoint {
  slot: string;
  total: number;
  blocked: number;
}

export interface SituationOverviewPayload {
  today: {
    total: number;
    guangdong: number;
    blocked: number;
    whitelist: number;
  };
  windows: {
    fiveMinutes: { total: number; blocked: number };
    oneHour: { total: number; blocked: number };
    twentyFourHours: { total: number; blocked: number };
  };
  riskDistribution: Array<{ riskLevel: string; count: number }>;
  topProvinces: Array<{ province: string; total: number; blocked: number }>;
  trends: {
    fiveMinutes: SituationTrendPoint[];
    oneHour: SituationTrendPoint[];
    twentyFourHours: SituationTrendPoint[];
  };
}

export interface SituationMapPoint {
  ip: string;
  country: string | null;
  province: string | null;
  city: string | null;
  lng: number;
  lat: number;
  count: number;
  blocked: boolean;
  riskLevel: SituationRiskLevel;
  lastSeen: string;
}

export interface SituationMapPayload {
  points: SituationMapPoint[];
  stats: {
    total: number;
    guangdong: number;
    blocked: number;
    whitelist: number;
  };
}

export interface IpWhitelistEntryRecord {
  id: number;
  ipCidr: string;
  remark: string | null;
  createdBy: string | null;
  enabled: boolean;
  expiresAt: string | null;
  createdAt: string;
}

const defaultAccessPolicyConfig: AccessPolicyConfig = {
  allowProvinces: ["广东省"],
  allowWhitelist: true,
  blockUnknownRegion: true,
  adminBypass: true,
  allowLocalhost: true,
};

const memoryState = {
  accessLogs: [] as AccessLogRecord[],
  whitelist: [] as IpWhitelistEntryRecord[],
  policy: {
    id: 1,
    name: "广东省访问策略",
    policyType: POLICY_TYPE,
    enabled: true,
    config: defaultAccessPolicyConfig,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } as AccessPolicyRecord,
};

let memorySeq = 1;
let whitelistCache:
  | {
      expiresAt: number;
      cidrs: string[];
    }
  | null = null;
let lastAccessLogPruneAt = 0;

function normalizePage(value: number | undefined, fallback: number) {
  if (!value || Number.isNaN(value) || value <= 0) return fallback;
  return Math.floor(value);
}

function normalizePageSize(value: number | undefined, fallback: number, max = 200) {
  const pageSize = normalizePage(value, fallback);
  return Math.min(pageSize, max);
}

function toIso(value: Date | null | undefined) {
  return value ? value.toISOString() : null;
}

function getEastEightParts(date: Date) {
  const formatter = new Intl.DateTimeFormat("zh-CN", {
    timeZone: EAST_EIGHT_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const getValue = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "00";

  return {
    year: getValue("year"),
    month: getValue("month"),
    day: getValue("day"),
    hour: getValue("hour"),
    minute: getValue("minute"),
    second: getValue("second"),
  };
}

function getEastEightDayStart(date: Date) {
  const parts = getEastEightParts(date);
  return new Date(`${parts.year}-${parts.month}-${parts.day}T00:00:00+08:00`);
}

function asRecord(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {} as Record<string, unknown>;
  }
  return value as Record<string, unknown>;
}

function hashIp(ip: string) {
  return `sha256:${createHash("sha256").update(ip).digest("hex")}`;
}

function readGeoMeta(metadata: Record<string, unknown>) {
  return {
    lng: typeof metadata.lng === "number" ? metadata.lng : null,
    lat: typeof metadata.lat === "number" ? metadata.lat : null,
  };
}

function resolveAccessLogGeo(row: Pick<AccessLogRecord, "ip" | "country" | "province" | "city" | "isp" | "metadata">) {
  const metadata = asRecord(row.metadata);
  const geoMeta = readGeoMeta(metadata);
  return hydrateSituationGeoSnapshot({
    ip: row.ip,
    country: row.country,
    province: row.province,
    city: row.city,
    isp: row.isp,
    lng: geoMeta.lng,
    lat: geoMeta.lat,
  });
}

function normalizeUuid(value: string | null | undefined) {
  if (!value) return null;
  const trimmed = value.trim();
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  return null;
}

function normalizePolicyConfig(input: unknown): AccessPolicyConfig {
  const record = asRecord(input);
  const allowProvinces = Array.isArray(record.allow_provinces)
    ? record.allow_provinces
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean)
    : Array.isArray(record.allowProvinces)
      ? (record.allowProvinces as unknown[])
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean)
      : [];

  return {
    allowProvinces: allowProvinces.length > 0 ? allowProvinces : defaultAccessPolicyConfig.allowProvinces,
    allowWhitelist:
      typeof record.allow_whitelist === "boolean"
        ? record.allow_whitelist
        : typeof record.allowWhitelist === "boolean"
          ? record.allowWhitelist
          : defaultAccessPolicyConfig.allowWhitelist,
    blockUnknownRegion:
      typeof record.block_unknown_region === "boolean"
        ? record.block_unknown_region
        : typeof record.blockUnknownRegion === "boolean"
          ? record.blockUnknownRegion
          : defaultAccessPolicyConfig.blockUnknownRegion,
    adminBypass:
      typeof record.admin_bypass === "boolean"
        ? record.admin_bypass
        : typeof record.adminBypass === "boolean"
          ? record.adminBypass
          : defaultAccessPolicyConfig.adminBypass,
    allowLocalhost:
      typeof record.allow_localhost === "boolean"
        ? record.allow_localhost
        : typeof record.allowLocalhost === "boolean"
          ? record.allowLocalhost
          : defaultAccessPolicyConfig.allowLocalhost,
  };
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

function mapWhitelistRow(row: typeof ipWhitelist.$inferSelect): IpWhitelistEntryRecord {
  return {
    id: row.id,
    ipCidr: row.ipCidr,
    remark: row.remark,
    createdBy: row.createdBy,
    enabled: row.enabled,
    expiresAt: toIso(row.expiresAt),
    createdAt: row.createdAt.toISOString(),
  };
}

function mapPolicyRow(row: typeof accessPolicy.$inferSelect): AccessPolicyRecord {
  return {
    id: row.id,
    name: row.name,
    policyType: row.policyType,
    enabled: row.enabled,
    config: normalizePolicyConfig(row.config),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toPolicyConfigJson(config: AccessPolicyConfig) {
  return {
    allow_provinces: config.allowProvinces,
    allow_whitelist: config.allowWhitelist,
    block_unknown_region: config.blockUnknownRegion,
    admin_bypass: config.adminBypass,
    allow_localhost: config.allowLocalhost,
  };
}

function formatSlot(date: Date, withMinutes: boolean) {
  const parts = getEastEightParts(date);
  return withMinutes ? `${parts.hour}:${parts.minute}` : `${parts.hour}:00`;
}

function buildTrendPoints(
  rows: AccessLogRecord[],
  now: Date,
  bucketMs: number,
  count: number,
  withMinutes: boolean,
) {
  const start = now.getTime() - bucketMs * count;
  const points = Array.from({ length: count }, (_, index) => ({
    slotStart: start + bucketMs * index,
    total: 0,
    blocked: 0,
  }));

  for (const row of rows) {
    const ts = new Date(row.createdAt).getTime();
    if (ts < start || ts > now.getTime()) continue;
    const idx = Math.floor((ts - start) / bucketMs);
    if (idx < 0 || idx >= points.length) continue;
    points[idx].total += 1;
    if (row.isBlocked) points[idx].blocked += 1;
  }

  return points.map((point) => ({
    slot: formatSlot(new Date(point.slotStart + bucketMs), withMinutes),
    total: point.total,
    blocked: point.blocked,
  }));
}

function calculateOverview(rows: AccessLogRecord[], now: Date): SituationOverviewPayload {
  const nowTs = now.getTime();
  const dayStart = getEastEightDayStart(now);
  const dayStartTs = dayStart.getTime();
  const fiveMinutesAgoTs = nowTs - 5 * 60 * 1000;
  const oneHourAgoTs = nowTs - 60 * 60 * 1000;
  const oneDayAgoTs = nowTs - 24 * 60 * 60 * 1000;

  const riskCounter = new Map<string, number>();
  const provinceCounter = new Map<string, { total: number; blocked: number }>();

  const today = { total: 0, guangdong: 0, blocked: 0, whitelist: 0 };
  const windows = {
    fiveMinutes: { total: 0, blocked: 0 },
    oneHour: { total: 0, blocked: 0 },
    twentyFourHours: { total: 0, blocked: 0 },
  };

  for (const row of rows) {
    const ts = new Date(row.createdAt).getTime();
    if (ts < oneDayAgoTs || ts > nowTs) continue;

    const geo = resolveAccessLogGeo(row);
    const province = geo.province?.trim() || geo.country?.trim() || "未知地区";
    const provinceItem = provinceCounter.get(province) ?? { total: 0, blocked: 0 };
    provinceItem.total += 1;
    if (row.isBlocked) provinceItem.blocked += 1;
    provinceCounter.set(province, provinceItem);

    riskCounter.set(row.riskLevel, (riskCounter.get(row.riskLevel) ?? 0) + 1);

    windows.twentyFourHours.total += 1;
    if (row.isBlocked) windows.twentyFourHours.blocked += 1;

    if (ts >= oneHourAgoTs) {
      windows.oneHour.total += 1;
      if (row.isBlocked) windows.oneHour.blocked += 1;
    }
    if (ts >= fiveMinutesAgoTs) {
      windows.fiveMinutes.total += 1;
      if (row.isBlocked) windows.fiveMinutes.blocked += 1;
    }

    if (ts >= dayStartTs) {
      today.total += 1;
      if (row.isGuangdong || isGuangdongRegion(geo)) today.guangdong += 1;
      if (row.isBlocked) today.blocked += 1;
      if (row.isWhitelisted) today.whitelist += 1;
    }
  }

  const topProvinces = [...provinceCounter.entries()]
    .map(([province, stat]) => ({ province, total: stat.total, blocked: stat.blocked }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 8);

  const riskDistribution = [...riskCounter.entries()]
    .map(([riskLevel, count]) => ({ riskLevel, count }))
    .sort((a, b) => b.count - a.count);

  return {
    today,
    windows,
    riskDistribution,
    topProvinces,
    trends: {
      fiveMinutes: buildTrendPoints(rows, now, 60 * 1000, 5, true),
      oneHour: buildTrendPoints(rows, now, 5 * 60 * 1000, 12, true),
      twentyFourHours: buildTrendPoints(rows, now, 60 * 60 * 1000, 24, false),
    },
  };
}

function buildMapPayload(rows: AccessLogRecord[]): SituationMapPayload {
  const pointMap = new Map<string, SituationMapPoint>();
  let total = 0;
  let guangdong = 0;
  let blocked = 0;
  let whitelist = 0;

  for (const row of rows) {
    total += 1;
    const geo = resolveAccessLogGeo(row);
    if (row.isGuangdong || isGuangdongRegion(geo)) guangdong += 1;
    if (row.isBlocked) blocked += 1;
    if (row.isWhitelisted) whitelist += 1;

    const metadata = asRecord(row.metadata);
    const { lng: lngFromMeta, lat: latFromMeta } = readGeoMeta(metadata);
    const center =
      lngFromMeta !== null && latFromMeta !== null
        ? { lng: lngFromMeta, lat: latFromMeta }
        : resolveGeoCenter({ country: geo.country, province: geo.province, city: geo.city });

    if (!center) continue;

    const pointKey = `${geo.country ?? "未知"}:${geo.province ?? "未知"}:${geo.city ?? "未知"}:${center.lng}:${center.lat}`;
    const existing = pointMap.get(pointKey);
    if (!existing) {
      pointMap.set(pointKey, {
        ip: row.ip,
        country: geo.country,
        province: geo.province,
        city: geo.city,
        lng: center.lng,
        lat: center.lat,
        count: 1,
        blocked: row.isBlocked,
        riskLevel: row.riskLevel,
        lastSeen: row.createdAt,
      });
      continue;
    }

    existing.count += 1;
    existing.blocked = existing.blocked || row.isBlocked;
    if (new Date(row.createdAt).getTime() > new Date(existing.lastSeen).getTime()) {
      existing.lastSeen = row.createdAt;
      existing.ip = row.ip;
      existing.country = geo.country;
      existing.province = geo.province;
      existing.city = geo.city;
      existing.riskLevel = row.riskLevel;
    }
  }

  return {
    points: [...pointMap.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 200),
    stats: { total, guangdong, blocked, whitelist },
  };
}

export async function getAccessPolicy() {
  if (!isDatabaseConfigured()) {
    return memoryState.policy;
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(accessPolicy)
    .where(eq(accessPolicy.policyType, POLICY_TYPE))
    .limit(1);
  if (rows.length > 0) {
    return mapPolicyRow(rows[0]);
  }

  const [created] = await db
    .insert(accessPolicy)
    .values({
      name: "广东省访问策略",
      policyType: POLICY_TYPE,
      enabled: true,
      config: toPolicyConfigJson(defaultAccessPolicyConfig),
    })
    .returning();
  return mapPolicyRow(created);
}

export async function updateAccessPolicy(input: {
  enabled?: boolean;
  config?: Partial<AccessPolicyConfig>;
}) {
  const current = await getAccessPolicy();
  const nextConfig: AccessPolicyConfig = {
    ...current.config,
    ...(input.config ?? {}),
  };

  if (!isDatabaseConfigured()) {
    memoryState.policy = {
      ...current,
      enabled: input.enabled ?? current.enabled,
      config: nextConfig,
      updatedAt: new Date().toISOString(),
    };
    return memoryState.policy;
  }

  const db = getDb();
  const [updated] = await db
    .update(accessPolicy)
    .set({
      enabled: input.enabled ?? current.enabled,
      config: toPolicyConfigJson(nextConfig),
      updatedAt: new Date(),
    })
    .where(eq(accessPolicy.id, current.id))
    .returning();
  return mapPolicyRow(updated);
}

export async function listIpWhitelistEntries() {
  if (!isDatabaseConfigured()) {
    return [...memoryState.whitelist].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(ipWhitelist)
    .orderBy(desc(ipWhitelist.createdAt));
  return rows.map(mapWhitelistRow);
}

export async function createIpWhitelistEntry(input: {
  ipCidr: string;
  remark?: string | null;
  createdBy?: string | null;
  enabled?: boolean;
  expiresAt?: Date | null;
}) {
  const normalizedCidr = normalizeCidrInput(input.ipCidr);
  if (!normalizedCidr) {
    throw new Error("无效的 IP 或 CIDR 格式");
  }

  if (!isDatabaseConfigured()) {
    const exists = memoryState.whitelist.some((item) => item.ipCidr === normalizedCidr);
    if (exists) {
      throw new Error(`CIDR ${normalizedCidr} 已存在于白名单中`);
    }
    const created: IpWhitelistEntryRecord = {
      id: ++memorySeq,
      ipCidr: normalizedCidr,
      remark: input.remark ?? null,
      createdBy: normalizeUuid(input.createdBy ?? null),
      enabled: input.enabled ?? true,
      expiresAt: toIso(input.expiresAt),
      createdAt: new Date().toISOString(),
    };
    memoryState.whitelist.unshift(created);
    whitelistCache = null;
    return created;
  }

  const db = getDb();
  const duplicated = await db
    .select({ id: ipWhitelist.id })
    .from(ipWhitelist)
    .where(eq(ipWhitelist.ipCidr, normalizedCidr))
    .limit(1);
  if (duplicated.length > 0) {
    throw new Error(`CIDR ${normalizedCidr} 已存在于白名单中`);
  }

  const [created] = await db
    .insert(ipWhitelist)
    .values({
      ipCidr: normalizedCidr,
      remark: input.remark ?? null,
      createdBy: normalizeUuid(input.createdBy ?? null),
      enabled: input.enabled ?? true,
      expiresAt: input.expiresAt ?? null,
    })
    .returning();
  whitelistCache = null;
  return mapWhitelistRow(created);
}

export async function deleteIpWhitelistEntry(id: number) {
  if (!isDatabaseConfigured()) {
    const before = memoryState.whitelist.length;
    memoryState.whitelist = memoryState.whitelist.filter((item) => item.id !== id);
    whitelistCache = null;
    return before !== memoryState.whitelist.length;
  }

  const db = getDb();
  const deleted = await db.delete(ipWhitelist).where(eq(ipWhitelist.id, id)).returning({ id: ipWhitelist.id });
  whitelistCache = null;
  return deleted.length > 0;
}

export async function checkIpWhitelisted(ip: string, now = new Date()) {
  const normalizedIp = normalizeIp(ip);
  if (!normalizedIp) {
    return false;
  }

  if (!isDatabaseConfigured()) {
    return memoryState.whitelist.some((entry) => {
      if (!entry.enabled) return false;
      if (entry.expiresAt && new Date(entry.expiresAt).getTime() <= now.getTime()) return false;
      return cidrContainsIp(entry.ipCidr, normalizedIp);
    });
  }

  const nowTs = now.getTime();
  if (!whitelistCache || whitelistCache.expiresAt <= nowTs) {
    const db = getDb();
    const rows = await db
      .select({ cidr: ipWhitelist.ipCidr })
      .from(ipWhitelist)
      .where(
        and(
          eq(ipWhitelist.enabled, true),
          or(isNull(ipWhitelist.expiresAt), gte(ipWhitelist.expiresAt, now)),
        ),
      );
    whitelistCache = {
      expiresAt: nowTs + WHITELIST_CACHE_TTL_MS,
      cidrs: rows.map((row) => row.cidr),
    };
  }

  return whitelistCache.cidrs.some((cidr) => cidrContainsIp(cidr, normalizedIp));
}

export async function createAccessLog(input: AccessLogInput) {
  await pruneOldAccessLogs(input.createdAt ?? new Date());
  const ip = normalizeIp(input.ip);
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

  if (!isDatabaseConfigured()) {
    const record: AccessLogRecord = {
      id: ++memorySeq,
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

  if (!isDatabaseConfigured()) {
    let items = [...memoryState.accessLogs];
    const pathFilter = filter.path;
    if (filter.ip) items = items.filter((item) => item.ip === filter.ip);
    if (filter.riskLevel) items = items.filter((item) => item.riskLevel === filter.riskLevel);
    if (filter.isBlocked !== undefined) {
      items = items.filter((item) => item.isBlocked === filter.isBlocked);
    }
    if (pathFilter) items = items.filter((item) => item.path?.includes(pathFilter) ?? false);
    if (filter.from) {
      const fromTs = filter.from.getTime();
      items = items.filter((item) => new Date(item.createdAt).getTime() >= fromTs);
    }
    if (filter.to) {
      const toTs = filter.to.getTime();
      items = items.filter((item) => new Date(item.createdAt).getTime() <= toTs);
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
  if (filter.riskLevel) conditions.push(eq(accessLog.riskLevel, filter.riskLevel));
  if (filter.isBlocked !== undefined) conditions.push(eq(accessLog.isBlocked, filter.isBlocked));
  if (filter.path) conditions.push(sql`${accessLog.path} ILIKE ${`%${filter.path}%`}`);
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
}) {
  await pruneOldAccessLogs();
  const since = input.since ?? new Date(Date.now() - 5 * 60 * 1000);
  const limit = normalizePageSize(input.limit, 50, 500);

  if (!isDatabaseConfigured()) {
    return memoryState.accessLogs
      .filter((item) => new Date(item.createdAt).getTime() >= since.getTime())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(accessLog)
    .where(gte(accessLog.createdAt, since))
    .orderBy(desc(accessLog.createdAt))
    .limit(limit);
  return rows.map(mapAccessLogRow);
}

async function listSituationAccessLogsInRange(input: { from: Date; to: Date }) {
  await pruneOldAccessLogs(input.to);
  if (!isDatabaseConfigured()) {
    return memoryState.accessLogs
      .filter((item) => {
        const ts = new Date(item.createdAt).getTime();
        return ts >= input.from.getTime() && ts <= input.to.getTime();
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(accessLog)
    .where(and(gte(accessLog.createdAt, input.from), lte(accessLog.createdAt, input.to)))
    .orderBy(desc(accessLog.createdAt))
    .limit(20_000);
  return rows.map(mapAccessLogRow);
}

export async function getSituationOverview(now = new Date()) {
  const from = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const rows = await listSituationAccessLogsInRange({ from, to: now });
  return calculateOverview(rows, now);
}

export async function getSituationMap(now = new Date()) {
  const from = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const rows = await listSituationAccessLogsInRange({ from, to: now });
  return buildMapPayload(rows);
}

async function pruneOldAccessLogs(now = new Date()) {
  if (now.getTime() - lastAccessLogPruneAt < ACCESS_LOG_PRUNE_INTERVAL_MS) {
    return;
  }

  const cutoff = new Date(now.getTime() - ACCESS_LOG_RETENTION_MS);
  lastAccessLogPruneAt = now.getTime();

  if (!isDatabaseConfigured()) {
    memoryState.accessLogs = memoryState.accessLogs.filter(
      (item) => new Date(item.createdAt).getTime() >= cutoff.getTime(),
    );
    return;
  }

  const db = getDb();
  await db.delete(accessLog).where(lt(accessLog.createdAt, cutoff));
}
