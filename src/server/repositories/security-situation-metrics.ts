import type {
  AccessLogRecord,
  SituationOverviewPayload,
  SituationMapPayload,
  SituationMapPoint,
} from "@/lib/security/types";
import { asRecord } from "./security-situation-shared";
import type { SituationGeoLocation } from "@/lib/security/situation-geo";
import { normalizeValidIp } from "@/lib/security/ip-utils";
import {
  hydrateSituationGeoSnapshot,
  isGuangdongRegion,
  resolveGeoCenter,
} from "@/lib/security/situation-geo";

const EAST_EIGHT_TIMEZONE = "Asia/Shanghai";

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
  mapping?: SituationGeoLocation,
) {
  const metadata = asRecord(row.metadata);
  const geoMeta = readGeoMeta(metadata);
  return hydrateSituationGeoSnapshot({
    mapping,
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

export function calculateOverview(
  rows: AccessLogRecord[],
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
    const ts = new Date(row.createdAt).getTime();
    if (ts < oneDayAgoTs || ts > nowTs) continue;

    const geo = resolveAccessLogGeo(row);
    const province = geo.province?.trim() || geo.country?.trim() || "未知地区";
    const provinceItem = provinceCounter.get(province) ?? {
      total: 0,
      blocked: 0,
    };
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

export function buildMapPayload(rows: AccessLogRecord[], mappings?: Map<string, SituationGeoLocation>): SituationMapPayload {
  const pointMap = new Map<string, SituationMapPoint>();
  let total = 0;
  let guangdong = 0;
  let blocked = 0;
  let whitelist = 0;

  for (const row of rows) {
    total += 1;
    const geo = resolveAccessLogGeo(row, mappings?.get(normalizeValidIp(row.ip) ?? ""));
    if (row.isGuangdong || isGuangdongRegion(geo)) guangdong += 1;
    if (row.isBlocked) blocked += 1;
    if (row.isWhitelisted) whitelist += 1;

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
        count: 1,
        blocked: row.isBlocked,
        riskLevel: row.riskLevel,
        lastSeen: row.createdAt,
      });
      continue;
    }

    existing.count += 1;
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
