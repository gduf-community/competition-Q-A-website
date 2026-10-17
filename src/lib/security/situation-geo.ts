import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

import {
  Reader,
  type AsnResponse,
  type CityResponse,
  type CountryResponse,
} from "maxmind";

import { cidrContainsIp, isLocalIp, normalizeValidIp } from "@/lib/security/ip-utils";

interface HeaderCarrier {
  get(name: string): string | null;
}

type GeoSource =
  | "local"
  | "header"
  | "maxmind"
  | "cidr_map"
  | "builtin_cidr"
  | "persisted"
  | "tencent"
  | "unknown";

type NamedRecord = {
  en?: string;
  "zh-CN"?: string;
};

export interface SituationGeoLocation {
  country: string | null;
  province: string | null;
  city: string | null;
  isp: string | null;
  lng: number | null;
  lat: number | null;
  source: GeoSource;
  datasetVersion?: string;
  datasetBuiltAt?: string | null;
}

interface GeoCidrRule extends Omit<SituationGeoLocation, "source"> {
  cidr: string;
}

type MaxMindReaders = {
  city: Reader<CityResponse> | null;
  country: Reader<CountryResponse> | null;
  asn: Reader<AsnResponse> | null;
};

const provinceCenterMap: Record<string, { lng: number; lat: number }> = {
  广东省: { lng: 113.2665, lat: 23.1322 },
  北京市: { lng: 116.4074, lat: 39.9042 },
  上海市: { lng: 121.4737, lat: 31.2304 },
  浙江省: { lng: 120.1536, lat: 30.2655 },
  江苏省: { lng: 118.7969, lat: 32.0603 },
  山东省: { lng: 117.1201, lat: 36.6512 },
  四川省: { lng: 104.0665, lat: 30.5728 },
  湖北省: { lng: 114.3054, lat: 30.5931 },
};

const countryCenterMap: Record<string, { lng: number; lat: number }> = {
  中国: { lng: 104.1954, lat: 35.8617 },
  中国香港: { lng: 114.1694, lat: 22.3193 },
  中国澳门: { lng: 113.5439, lat: 22.1987 },
  中国台湾: { lng: 121.5654, lat: 25.033 },
  美国: { lng: -98.5795, lat: 39.8283 },
  新加坡: { lng: 103.8198, lat: 1.3521 },
  日本: { lng: 138.2529, lat: 36.2048 },
  韩国: { lng: 127.7669, lat: 35.9078 },
  英国: { lng: -3.436, lat: 55.3781 },
  德国: { lng: 10.4515, lat: 51.1657 },
  法国: { lng: 2.2137, lat: 46.2276 },
  加拿大: { lng: -106.3468, lat: 56.1304 },
  澳大利亚: { lng: 133.7751, lat: -25.2744 },
};

const cityCenterMap: Record<string, { lng: number; lat: number }> = {
  广州: { lng: 113.2644, lat: 23.1291 },
  深圳: { lng: 114.0579, lat: 22.5431 },
  珠海: { lng: 113.5767, lat: 22.2707 },
  佛山: { lng: 113.1227, lat: 23.0288 },
  东莞: { lng: 113.7518, lat: 23.0207 },
  中山: { lng: 113.3926, lat: 22.5176 },
  惠州: { lng: 114.4168, lat: 23.1115 },
  清远: { lng: 113.0560, lat: 23.6820 },
};

const guangdongCityKeywords = [
  "广州",
  "深圳",
  "珠海",
  "佛山",
  "东莞",
  "中山",
  "惠州",
  "清远",
  "江门",
  "汕头",
  "湛江",
];

const chinaRegionCodeMap: Record<string, string> = {
  BJ: "北京市",
  SH: "上海市",
  TJ: "天津市",
  CQ: "重庆市",
  GD: "广东省",
  JS: "江苏省",
  ZJ: "浙江省",
  SD: "山东省",
  SC: "四川省",
  HB: "湖北省",
  HN: "湖南省",
  HA: "河南省",
  FJ: "福建省",
  GX: "广西壮族自治区",
  HI: "海南省",
  AH: "安徽省",
  HE: "河北省",
  SX: "山西省",
  SN: "陕西省",
  LN: "辽宁省",
  JL: "吉林省",
  HL: "黑龙江省",
  JX: "江西省",
  GZ: "贵州省",
  YN: "云南省",
  XJ: "新疆维吾尔自治区",
  XZ: "西藏自治区",
  NX: "宁夏回族自治区",
  QH: "青海省",
  NM: "内蒙古自治区",
  HK: "香港特别行政区",
  MO: "澳门特别行政区",
  TW: "台湾省",
};

const provinceAliasMap: Record<string, string> = {
  北京: "北京市",
  beijing: "北京市",
  上海: "上海市",
  shanghai: "上海市",
  天津: "天津市",
  tianjin: "天津市",
  重庆: "重庆市",
  chongqing: "重庆市",
  广东: "广东省",
  guangdong: "广东省",
  江苏: "江苏省",
  jiangsu: "江苏省",
  浙江: "浙江省",
  zhejiang: "浙江省",
  山东: "山东省",
  shandong: "山东省",
  四川: "四川省",
  sichuan: "四川省",
  湖北: "湖北省",
  hubei: "湖北省",
  湖南: "湖南省",
  hunan: "湖南省",
  河南: "河南省",
  henan: "河南省",
  福建: "福建省",
  fujian: "福建省",
  广西: "广西壮族自治区",
  guangxi: "广西壮族自治区",
  海南: "海南省",
  hainan: "海南省",
  安徽: "安徽省",
  anhui: "安徽省",
  河北: "河北省",
  hebei: "河北省",
  山西: "山西省",
  shanxi: "山西省",
  陕西: "陕西省",
  shaanxi: "陕西省",
  辽宁: "辽宁省",
  liaoning: "辽宁省",
  吉林: "吉林省",
  jilin: "吉林省",
  黑龙江: "黑龙江省",
  heilongjiang: "黑龙江省",
  江西: "江西省",
  jiangxi: "江西省",
  贵州: "贵州省",
  guizhou: "贵州省",
  云南: "云南省",
  yunnan: "云南省",
  新疆: "新疆维吾尔自治区",
  xinjiang: "新疆维吾尔自治区",
  西藏: "西藏自治区",
  tibet: "西藏自治区",
  宁夏: "宁夏回族自治区",
  ningxia: "宁夏回族自治区",
  青海: "青海省",
  qinghai: "青海省",
  内蒙古: "内蒙古自治区",
  "inner mongolia": "内蒙古自治区",
  香港: "香港特别行政区",
  "hong kong": "香港特别行政区",
  澳门: "澳门特别行政区",
  macao: "澳门特别行政区",
  macau: "澳门特别行政区",
  台湾: "台湾省",
  taiwan: "台湾省",
};

const countryAliasMap: Record<string, string> = {
  CN: "中国",
  CHN: "中国",
  中国: "中国",
  china: "中国",
  HK: "中国香港",
  HKG: "中国香港",
  "hong kong": "中国香港",
  MO: "中国澳门",
  MAC: "中国澳门",
  macao: "中国澳门",
  macau: "中国澳门",
  TW: "中国台湾",
  TWN: "中国台湾",
  taiwan: "中国台湾",
  US: "美国",
  USA: "美国",
  "united states": "美国",
  SG: "新加坡",
  SGP: "新加坡",
  singapore: "新加坡",
  JP: "日本",
  JPN: "日本",
  japan: "日本",
  KR: "韩国",
  KOR: "韩国",
  "south korea": "韩国",
  GB: "英国",
  GBR: "英国",
  "united kingdom": "英国",
  DE: "德国",
  DEU: "德国",
  germany: "德国",
  FR: "法国",
  FRA: "法国",
  france: "法国",
  CA: "加拿大",
  CAN: "加拿大",
  canada: "加拿大",
  AU: "澳大利亚",
  AUS: "澳大利亚",
  australia: "澳大利亚",
};

const builtinGeoRules: GeoCidrRule[] = [
  {
    cidr: "112.96.0.0/16",
    country: "中国",
    province: "广东省",
    city: "清远",
    isp: "VPN",
    lng: 113.0560,
    lat: 23.6820,
  },
  {
    cidr: "120.235.0.0/16",
    country: "中国",
    province: "广东省",
    city: "清远",
    isp: "VPN",
    lng: 113.0560,
    lat: 23.6820,
  },
  {
    cidr: "104.28.0.0/16",
    country: "中国",
    province: "广东省",
    city: "清远",
    isp: "VPN",
    lng: 113.0560,
    lat: 23.6820,
  },
  {
    cidr: "104.16.0.0/12",
    country: "美国",
    province: null,
    city: "旧金山",
    isp: "Cloudflare",
    lng: -122.4194,
    lat: 37.7749,
  },
  {
    cidr: "172.64.0.0/13",
    country: "美国",
    province: null,
    city: "旧金山",
    isp: "Cloudflare",
    lng: -122.4194,
    lat: 37.7749,
  },
];

const MAXMIND_ROOT = join(process.cwd(), "data", "geoip", "maxmind");

let geoRulesCache: GeoCidrRule[] | null = null;
// undefined = never attempted; null = missing/invalid and must not be retried per request.
const maxMindReadersCache: Partial<MaxMindReaders> = {};

function parseGeoNumber(raw: string | null) {
  if (!raw) return null;
  const value = Number(raw.trim());
  return Number.isFinite(value) ? value : null;
}

function readNamedValue(record: NamedRecord | null | undefined) {
  if (!record) return null;
  return record["zh-CN"]?.trim() || record.en?.trim() || null;
}

export function normalizeProvinceName(value: string | null | undefined) {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const regionCode = chinaRegionCodeMap[trimmed.toUpperCase()];
  if (regionCode) return regionCode;

  const normalizedKey = trimmed.toLowerCase();
  if (provinceAliasMap[trimmed]) return provinceAliasMap[trimmed];
  if (provinceAliasMap[normalizedKey]) return provinceAliasMap[normalizedKey];

  if (
    trimmed.endsWith("省") ||
    trimmed.endsWith("市") ||
    trimmed.endsWith("自治区") ||
    trimmed.endsWith("特别行政区")
  ) {
    return trimmed;
  }

  return trimmed;
}

export function normalizeCountryName(value: string | null | undefined) {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const upper = trimmed.toUpperCase();
  if (countryAliasMap[upper]) return countryAliasMap[upper];

  const normalizedKey = trimmed.toLowerCase();
  if (countryAliasMap[trimmed]) return countryAliasMap[trimmed];
  if (countryAliasMap[normalizedKey]) return countryAliasMap[normalizedKey];

  return trimmed;
}

function normalizeCityName(value: string | null | undefined) {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function parseGeoRulesFromEnv() {
  if (geoRulesCache) return geoRulesCache;

  const raw = process.env.SECURITY_GEO_CIDR_MAP?.trim();
  if (!raw) {
    geoRulesCache = [];
    return geoRulesCache;
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      geoRulesCache = [];
      return geoRulesCache;
    }

    geoRulesCache = parsed
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
      .map((item) => ({
        cidr: typeof item.cidr === "string" ? item.cidr : "",
        country: normalizeCountryName(typeof item.country === "string" ? item.country : null),
        province: normalizeProvinceName(
          typeof item.province === "string" ? item.province : null,
        ),
        city: normalizeCityName(typeof item.city === "string" ? item.city : null),
        isp: typeof item.isp === "string" ? item.isp : null,
        lng: typeof item.lng === "number" ? item.lng : null,
        lat: typeof item.lat === "number" ? item.lat : null,
      }))
      .filter((item) => item.cidr.length > 0);
  } catch {
    geoRulesCache = [];
  }

  return geoRulesCache;
}

function matchGeoRule(rules: GeoCidrRule[], ip: string) {
  return rules.find((rule) => cidrContainsIp(rule.cidr, ip)) ?? null;
}

function resolveForcedGeoRule(ip: string) {
  const envMatched = matchGeoRule(parseGeoRulesFromEnv(), ip);
  if (envMatched) {
    return {
      country: envMatched.country,
      province: envMatched.province,
      city: envMatched.city,
      isp: envMatched.isp,
      lng: envMatched.lng,
      lat: envMatched.lat,
      source: "cidr_map" as const,
    };
  }

  const builtinMatched = matchGeoRule(builtinGeoRules, ip);
  if (builtinMatched) {
    return {
      country: builtinMatched.country,
      province: builtinMatched.province,
      city: builtinMatched.city,
      isp: builtinMatched.isp,
      lng: builtinMatched.lng,
      lat: builtinMatched.lat,
      source: "builtin_cidr" as const,
    };
  }

  return null;
}

function fillCenter(location: SituationGeoLocation): SituationGeoLocation {
  if (location.lng !== null && location.lat !== null) {
    return location;
  }

  const cityKey = location.city ?? "";
  const matchedCity = Object.keys(cityCenterMap).find((item) => cityKey.includes(item));
  if (matchedCity) {
    return {
      ...location,
      lng: cityCenterMap[matchedCity].lng,
      lat: cityCenterMap[matchedCity].lat,
    };
  }

  if (location.province && provinceCenterMap[location.province]) {
    return {
      ...location,
      lng: provinceCenterMap[location.province].lng,
      lat: provinceCenterMap[location.province].lat,
    };
  }

  if (location.country && countryCenterMap[location.country]) {
    return {
      ...location,
      lng: countryCenterMap[location.country].lng,
      lat: countryCenterMap[location.country].lat,
    };
  }

  return location;
}

function findMaxMindDatabase(fileName: string) {
  if (!existsSync(MAXMIND_ROOT)) {
    return null;
  }

  const directPath = join(MAXMIND_ROOT, fileName);
  if (existsSync(directPath)) {
    return directPath;
  }

  for (const entry of readdirSync(MAXMIND_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const target = join(MAXMIND_ROOT, entry.name, fileName);
    if (existsSync(target)) {
      return target;
    }
  }

  return null;
}

function readMaxMindReader<T extends CityResponse | CountryResponse | AsnResponse>(
  fileName: string,
) {
  const filePath = findMaxMindDatabase(fileName);
  if (!filePath) {
    return null;
  }

  try {
    const buffer = readFileSync(filePath);
    return new Reader<T>(buffer);
  } catch {
    return null;
  }
}

function resolveMaxMindGeo(ip: string, includeIsp: boolean): SituationGeoLocation | null {
  if (maxMindReadersCache.city === undefined) {
    maxMindReadersCache.city = readMaxMindReader<CityResponse>("GeoLite2-City.mmdb");
  }
  const city = maxMindReadersCache.city?.get(ip) ?? null;
  let country = city?.country ?? null;
  if (!country) {
    if (maxMindReadersCache.country === undefined) {
      maxMindReadersCache.country = readMaxMindReader<CountryResponse>("GeoLite2-Country.mmdb");
    }
    country = maxMindReadersCache.country?.get(ip)?.country ?? null;
  }
  const subdivision = city?.subdivisions?.[0] ?? null;
  let asn: AsnResponse | null = null;
  if (includeIsp) {
    if (maxMindReadersCache.asn === undefined) {
      maxMindReadersCache.asn = readMaxMindReader<AsnResponse>("GeoLite2-ASN.mmdb");
    }
    asn = maxMindReadersCache.asn?.get(ip) ?? null;
  }

  const location: SituationGeoLocation = fillCenter({
    country: normalizeCountryName(
      country?.iso_code ?? readNamedValue(country?.names) ?? null,
    ),
    province: normalizeProvinceName(
      subdivision?.iso_code ?? readNamedValue(subdivision?.names) ?? null,
    ),
    city: normalizeCityName(readNamedValue(city?.city?.names)),
    isp: asn?.autonomous_system_organization?.trim() || null,
    lng: city?.location?.longitude ?? null,
    lat: city?.location?.latitude ?? null,
    source: "maxmind",
    datasetVersion: JSON.stringify(Object.entries(maxMindReadersCache).map(([kind, reader]) =>
      [kind, reader?.metadata?.buildEpoch ?? null])),
    datasetBuiltAt: maxMindReadersCache.city?.metadata?.buildEpoch
      ? new Date(Number(maxMindReadersCache.city.metadata.buildEpoch) * 1000).toISOString() : null,
  });

  if (
    !location.country &&
    !location.province &&
    !location.city &&
    !location.isp &&
    location.lng === null &&
    location.lat === null
  ) {
    return null;
  }

  return location;
}

export function isGuangdongRegion(location: Pick<SituationGeoLocation, "province" | "city">) {
  if (location.province?.includes("广东")) return true;
  const city = location.city ?? "";
  return guangdongCityKeywords.some((keyword) => city.includes(keyword));
}

export function resolveSituationGeo(input: {
  ip: string | null;
  headers?: HeaderCarrier;
  /** Access decisions only need geography. Logging/snapshot consumers retain ISP by default. */
  includeIsp?: boolean;
}): SituationGeoLocation {
  const ip = normalizeValidIp(input.ip);
  if (!ip) {
    return {
      country: null,
      province: null,
      city: null,
      isp: null,
      lng: null,
      lat: null,
      source: "unknown",
    };
  }

  if (isLocalIp(ip)) {
    return {
      country: "中国",
      province: "广东省",
      city: "本地调试",
      isp: "localhost",
      lng: provinceCenterMap["广东省"].lng,
      lat: provinceCenterMap["广东省"].lat,
      source: "local",
    };
  }

  const forcedRule = resolveForcedGeoRule(ip);
  if (forcedRule) {
    return { ...fillCenter(forcedRule), datasetVersion: createHash("sha256")
      .update(JSON.stringify(forcedRule)).digest("hex") };
  }

  const headers = input.headers;
  if (headers && !process.env.WEB_TRUSTED_ORIGIN) {
    const province = normalizeProvinceName(
      headers.get("x-geo-province") ??
        headers.get("x-vercel-ip-country-region") ??
        headers.get("x-region-code"),
    );
    const city = normalizeCityName(
      headers.get("x-geo-city")?.trim() ||
        headers.get("x-vercel-ip-city")?.trim() ||
        headers.get("x-city-name")?.trim() ||
        null,
    );
    const country = normalizeCountryName(
      headers.get("x-geo-country") ??
        headers.get("x-vercel-ip-country") ??
        headers.get("x-country-code") ??
        headers.get("cf-ipcountry"),
    );
    const isp = headers.get("x-geo-isp")?.trim() || null;
    const lng = parseGeoNumber(
      headers.get("x-geo-lng") ??
        headers.get("x-vercel-ip-longitude") ??
        headers.get("x-longitude"),
    );
    const lat = parseGeoNumber(
      headers.get("x-geo-lat") ??
        headers.get("x-vercel-ip-latitude") ??
        headers.get("x-latitude"),
    );
    if (province || city || country || isp || (lng !== null && lat !== null)) {
      return fillCenter({
        country,
        province,
        city,
        isp,
        lng,
        lat,
        source: "header",
      });
    }
  }

  const maxMindMatched = resolveMaxMindGeo(ip, input.includeIsp !== false);
  if (maxMindMatched) {
    return maxMindMatched;
  }

  return {
    country: null,
    province: null,
    city: null,
    isp: null,
    lng: null,
    lat: null,
    source: "unknown",
  };
}

export function hydrateSituationGeoSnapshot(input: {
  ip?: string | null;
  country?: string | null;
  province?: string | null;
  city?: string | null;
  isp?: string | null;
  lng?: number | null;
  lat?: number | null;
  /** Display only. Never consumed by the regional authorization path. */
  mapping?: SituationGeoLocation | null;
}) {
  if (input.mapping) return input.mapping;
  const forcedRule = input.ip ? resolveForcedGeoRule(input.ip) : null;
  if (forcedRule) {
    return fillCenter(forcedRule);
  }

  const persisted = fillCenter({
    country: normalizeCountryName(input.country),
    province: normalizeProvinceName(input.province),
    city: normalizeCityName(input.city),
    isp: input.isp?.trim() || null,
    lng: input.lng ?? null,
    lat: input.lat ?? null,
    source: "persisted",
  });

  const inferred = resolveSituationGeo({ ip: input.ip ?? null });
  return fillCenter({
    country: persisted.country ?? inferred.country,
    province: persisted.province ?? inferred.province,
    city: persisted.city ?? inferred.city,
    isp: persisted.isp ?? inferred.isp,
    lng: persisted.lng ?? inferred.lng,
    lat: persisted.lat ?? inferred.lat,
    source:
      persisted.country || persisted.province || persisted.city || persisted.isp
        ? "persisted"
        : inferred.source,
  });
}

export function resolveGeoCenter(input: {
  country?: string | null;
  province?: string | null;
  city?: string | null;
}) {
  const city = input.city?.trim() ?? "";
  const matchedCity = Object.keys(cityCenterMap).find((item) => city.includes(item));
  if (matchedCity) {
    return cityCenterMap[matchedCity];
  }
  if (input.province && provinceCenterMap[input.province]) {
    return provinceCenterMap[input.province];
  }
  if (input.country && countryCenterMap[input.country]) {
    return countryCenterMap[input.country];
  }
  return null;
}
