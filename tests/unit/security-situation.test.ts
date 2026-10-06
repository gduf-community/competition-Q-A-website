import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessLogRecord } from "@/lib/security/types";
import {
  calculateOverview,
  buildMapPayload,
} from "@/server/repositories/security-situation-metrics";
import { maskIp } from "@/lib/security/ip-utils";
import { calculateSituationMetrics } from "@/components/security/security-situation-presentation";

const mapView = (map: ReturnType<typeof buildMapPayload>) => ({
  ...map,
  points: map.points.map((point) => ({ ...point, maskedIp: maskIp(point.ip) })),
});
const now = new Date("2026-10-05T16:00:00.000Z"); // East-eight midnight.
function row(
  offset: number,
  changes: Partial<AccessLogRecord> = {},
): AccessLogRecord {
  return {
    id: 1,
    ip: "invalid-synthetic-ip",
    ipHash: null,
    country: null,
    province: null,
    city: null,
    isp: null,
    path: null,
    method: null,
    userAgent: null,
    referer: null,
    isGuangdong: false,
    isWhitelisted: false,
    isBlocked: false,
    riskLevel: "low",
    reason: null,
    userId: null,
    metadata: {},
    createdAt: new Date(now.getTime() + offset).toISOString(),
    ...changes,
  };
}

test("situation keeps east-eight day and inclusive rolling windows with fixed now", () => {
  const result = calculateOverview(
    [
      -86400001, -86400000, -86399999, -3600001, -3600000, -3599999, -300001,
      -300000, -299999, -1, 0, 1,
    ].map((offset) => row(offset)),
    now,
  );
  assert.deepEqual(result.today, {
    total: 1,
    guangdong: 0,
    blocked: 0,
    whitelist: 0,
  });
  assert.equal(result.windows.twentyFourHours.total, 10);
  assert.equal(result.windows.oneHour.total, 7);
  assert.equal(result.windows.fiveMinutes.total, 4);
  // Existing trend buckets are half-open at now, unlike the inclusive summary.
  assert.equal(
    result.trends.fiveMinutes.reduce((sum, point) => sum + point.total, 0),
    3,
  );
  assert.equal(
    result.trends.oneHour.reduce((sum, point) => sum + point.total, 0),
    6,
  );
  assert.equal(
    result.trends.twentyFourHours.reduce((sum, point) => sum + point.total, 0),
    9,
  );
  assert.equal(result.trends.oneHour.at(-1)?.slot, "00:00");
  const afterMidnight = calculateOverview(
    [row(-1), row(0), row(1)],
    new Date(now.getTime() + 1),
  );
  assert.equal(afterMidnight.today.total, 2);
});

test("situation counts duplicates and keeps unknown geography in totals without a map point", () => {
  const records = [
    row(-1, { isBlocked: true, isWhitelisted: true, riskLevel: "critical" }),
    row(-1, { riskLevel: "high" }),
  ];
  const overview = calculateOverview(records, now);
  assert.deepEqual(overview.windows.fiveMinutes, { total: 2, blocked: 1 });
  assert.deepEqual(overview.topProvinces, [
    { province: "未知地区", total: 2, blocked: 1 },
  ]);
  const map = buildMapPayload(records);
  assert.deepEqual(map, {
    points: [],
    stats: { total: 2, blocked: 1, whitelist: 1, guangdong: 0 },
  });
  const metrics = calculateSituationMetrics(overview, mapView(map));
  assert.equal(metrics.blockedRate24h, 50);
  assert.equal(metrics.highRiskCount, 2);
  assert.equal(metrics.guangdongRatio, 0);
});

test("map merges locations, ORs blocking and uses the latest event while keeping tied order", () => {
  const location = {
    country: "中国",
    province: "广东省",
    city: "广州市",
    metadata: { lng: 113.2644, lat: 23.1291 },
  };
  const old = row(-1000, {
    ...location,
    ip: "invalid-old",
    isBlocked: true,
    riskLevel: "critical",
  });
  const latest = row(-1, {
    ...location,
    ip: "invalid-latest",
    isWhitelisted: true,
    riskLevel: "low",
  });
  const tied = { ...latest, ip: "invalid-tied", riskLevel: "high" as const };
  const result = buildMapPayload([old, latest, tied]);
  assert.deepEqual(result.stats, {
    total: 3,
    guangdong: 3,
    blocked: 1,
    whitelist: 2,
  });
  assert.equal(result.points.length, 1);
  assert.equal(result.points[0].count, 3);
  assert.equal(result.points[0].blocked, true);
  assert.equal(result.points[0].ip, latest.ip);
  assert.equal(result.points[0].riskLevel, "low");
  assert.equal(
    calculateSituationMetrics(
      calculateOverview([old, latest, tied], now),
      mapView(result),
    ).guangdongRatio,
    100,
  );
});

test("empty situation retains fixed bucket counts and zero denominator presentation", () => {
  const overview = calculateOverview([], now),
    map = buildMapPayload([]);
  assert.deepEqual(
    Object.values(overview.trends).map((points) => points.length),
    [5, 12, 24],
  );
  assert.deepEqual(
    calculateSituationMetrics(overview, mapView(map)),
    calculateSituationMetrics(null, null),
  );
  assert.ok(
    Object.values(calculateSituationMetrics(overview, mapView(map))).every(
      (value) => value === 0,
    ),
  );
});
