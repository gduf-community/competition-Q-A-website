import type {
  AccessLogRecord,
  SituationOverviewPayload,
  SituationMapPayload,
  SituationMapPoint,
} from "@/lib/security/types";
import { asRecord } from "./security-repository-shared";
import {
  hydrateSituationGeoSnapshot,
  isGuangdongRegion,
  resolveGeoCenter,
} from "@/lib/security/situation-geo";

const EAST_EIGHT_TIMEZONE = "Asia/Shanghai";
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

export type SituationMetricRow = Pick<AccessLogRecord, "ip" | "country" | "province" | "city" | "isp" | "metadata" | "createdAt" | "riskLevel" | "isGuangdong" | "isBlocked" | "isWhitelisted"> & { count?: number };

function getEastEightParts(date: Date) {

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

function readGeoMeta(metadata: Record<string, unknown>) {
  return {
    lng: typeof metadata.lng === "number" ? metadata.lng : null,
    lat: typeof metadata.lat === "number" ? metadata.lat : null,
  };
}

function resolveAccessLogGeo(
  row: Pick<
    AccessLogRecord,
    "ip" | "country" | "province" | "city" | "isp" | "metadata"
  >,
) {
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

function formatSlot(date: Date, withMinutes: boolean) {
  const parts = getEastEightParts(date);
  return withMinutes ? `${parts.hour}:${parts.minute}` : `${parts.hour}:00`;
}

function buildTrendPoints(
  rows: SituationMetricRow[],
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
    points[idx].total += row.count ?? 1;
    if (row.isBlocked) points[idx].blocked += row.count ?? 1;
  }

  return points.map((point) => ({
    slot: formatSlot(new Date(point.slotStart + bucketMs), withMinutes),
    total: point.total,
    blocked: point.blocked,
  }));
}

export function calculateOverview(
  rows: SituationMetricRow[],
  now: Date,
): SituationOverviewPayload {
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
    const count = row.count ?? 1;
    const ts = new Date(row.createdAt).getTime();
    if (ts < oneDayAgoTs || ts > nowTs) continue;

    const geo = resolveAccessLogGeo(row);
    const province = geo.province?.trim() || geo.country?.trim() || "未知地区";
    const provinceItem = provinceCounter.get(province) ?? {
      total: 0,
      blocked: 0,
    };
    provinceItem.total += count;
    if (row.isBlocked) provinceItem.blocked += count;
    provinceCounter.set(province, provinceItem);

    riskCounter.set(row.riskLevel, (riskCounter.get(row.riskLevel) ?? 0) + count);

    windows.twentyFourHours.total += count;
    if (row.isBlocked) windows.twentyFourHours.blocked += count;

    if (ts >= oneHourAgoTs) {
      windows.oneHour.total += count;
      if (row.isBlocked) windows.oneHour.blocked += count;
    }
    if (ts >= fiveMinutesAgoTs) {
      windows.fiveMinutes.total += count;
      if (row.isBlocked) windows.fiveMinutes.blocked += count;
    }

    if (ts >= dayStartTs) {
      today.total += count;
      if (row.isGuangdong || isGuangdongRegion(geo)) today.guangdong += count;
      if (row.isBlocked) today.blocked += count;
      if (row.isWhitelisted) today.whitelist += count;
    }
  }

  const topProvinces = [...provinceCounter.entries()]
    .map(([province, stat]) => ({
      province,
      total: stat.total,
      blocked: stat.blocked,
    }))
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

export function buildMapPayload(rows: SituationMetricRow[]): SituationMapPayload {
  const pointMap = new Map<string, SituationMapPoint>();
  let total = 0;
  let guangdong = 0;
  let blocked = 0;
  let whitelist = 0;

  for (const row of rows) {
    const count = row.count ?? 1;
    total += count;
    const geo = resolveAccessLogGeo(row);
    if (row.isGuangdong || isGuangdongRegion(geo)) guangdong += count;
    if (row.isBlocked) blocked += count;
    if (row.isWhitelisted) whitelist += count;

    const metadata = asRecord(row.metadata);
    const { lng: lngFromMeta, lat: latFromMeta } = readGeoMeta(metadata);
    const center =
      lngFromMeta !== null && latFromMeta !== null
        ? { lng: lngFromMeta, lat: latFromMeta }
        : resolveGeoCenter({
            country: geo.country,
            province: geo.province,
            city: geo.city,
          });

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
        count,
        blocked: row.isBlocked,
        riskLevel: row.riskLevel,
        lastSeen: row.createdAt,
      });
      continue;
    }

    existing.count += count;
    existing.blocked = existing.blocked || row.isBlocked;
    if (
      new Date(row.createdAt).getTime() > new Date(existing.lastSeen).getTime()
    ) {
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
