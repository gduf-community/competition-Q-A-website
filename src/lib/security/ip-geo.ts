import type { SituationGeoLocation } from "./situation-geo";
import { normalizeCountryName, normalizeProvinceName } from "./situation-geo";

export const GEO_DAY_MS = 86_400_000;
export interface IpGeoResult extends SituationGeoLocation {
  district: string | null;
  datasetVersion: string;
  resolvedAt: string;
  coordinateSystem: "WGS84" | "GCJ02" | "unknown";
}

export function geoInteger(name: string, fallback: number, min = 1, max = 3650) {
  const raw = process.env[name];
  if (!raw?.trim()) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${name}`);
  }
  return value;
}

export function geoCoverage(geo: SituationGeoLocation) {
  // Field coverage is not a probability of correctness.
  return geo.country && geo.province && geo.city ? "city" :
    geo.country && geo.province ? "province" : geo.country ? "country" : "unknown";
}

export function localGeoResult(geo: SituationGeoLocation, now = new Date()): IpGeoResult {
  return { ...geo, district: null, datasetVersion: geo.datasetVersion ?? geo.source,
    resolvedAt: now.toISOString(), coordinateSystem: geo.source === "maxmind" ? "WGS84" : "unknown" };
}

export function needsGeoEnrichment(geo: IpGeoResult, now = new Date()) {
  const maxAge = geoInteger("IP_GEO_DATASET_MAX_AGE_DAYS", 90) * GEO_DAY_MS;
  return geoCoverage(geo) !== "city" || ["unknown", "header"].includes(geo.source) ||
    (geo.source === "maxmind" && (!geo.datasetBuiltAt || now.getTime() - Date.parse(geo.datasetBuiltAt) > maxAge));
}

export function chooseDisplayGeo(local: IpGeoResult, remote: IpGeoResult | null) {
  const comparable = (value: string) => value.replace(/[省市]$/u, "");
  const conflict = Boolean(remote && (["country", "province", "city"] as const).some(key =>
    local[key] && remote[key] && comparable(local[key]!) !== comparable(remote[key]!)));
  const levels = ["unknown", "country", "province", "city"];
  // A conflict retains the complete local result; never manufacture a hybrid location.
  const display = remote && !conflict && levels.indexOf(geoCoverage(remote)) > levels.indexOf(geoCoverage(local))
    ? { ...remote, isp: remote.isp ?? local.isp } : local;
  return { display, conflict, coverage: geoCoverage(display) };
}

const text = (value: unknown) => typeof value === "string" && value.trim()
  ? value.trim().slice(0, 128) : null;

/** Persist only selected fields, never raw provider responses or request URLs. */
export function normalizeTencentGeo(body: unknown, now = new Date()): IpGeoResult | null {
  const data = body as { result?: { ad_info?: Record<string, unknown>; location?: Record<string, unknown> } } | null;
  const info = data?.result?.ad_info;
  if (!info) return null;
  const country = normalizeCountryName(text(info.nation));
  const province = normalizeProvinceName(text(info.province));
  const city = text(info.city);
  if (!country && !province && !city) return null;
  const point = data?.result?.location;
  const coordinate = (value: unknown, bound: number) => typeof value === "number" &&
    Number.isFinite(value) && Math.abs(value) <= bound ? value : null;
  const lng = coordinate(point?.lng, 180), lat = coordinate(point?.lat, 90);
  return { country, province, city, district: text(info.district), isp: null,
    lng: lng !== null && lat !== null ? lng : null, lat: lng !== null && lat !== null ? lat : null,
    source: "tencent", datasetVersion: "tencent-ip-v1:undisclosed", resolvedAt: now.toISOString(),
    coordinateSystem: "GCJ02" };
}
