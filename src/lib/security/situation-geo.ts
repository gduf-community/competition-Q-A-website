import { cidrContainsIp, isLocalIp, normalizeIp } from "@/lib/security/ip-utils";

interface HeaderCarrier {
  get(name: string): string | null;
}

export interface SituationGeoLocation {
  country: string | null;
  province: string | null;
  city: string | null;
  isp: string | null;
  lng: number | null;
  lat: number | null;
  source: "local" | "header" | "cidr_map" | "builtin_cidr" | "persisted" | "unknown";
}

interface GeoCidrRule extends Omit<SituationGeoLocation, "source"> {
  cidr: string;
}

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
};

const guangdongCityKeywords = [
  "广州",
  "深圳",
  "珠海",
  "佛山",
  "东莞",
  "中山",
  "惠州",
  "江门",
  "汕头",
  "湛江",
];

const chinaRegionCodeMap: Record<string, string> = {
  BJ: "北京市",
  SH: "上海市",
  GD: "广东省",
  JS: "江苏省",
  ZJ: "浙江省",
  SD: "山东省",
  SC: "四川省",
  HB: "湖北省",
};

const countryAliasMap: Record<string, string> = {
  CN: "中国",
  HK: "中国香港",
  MO: "中国澳门",
  TW: "中国台湾",
  US: "美国",
  SG: "新加坡",
  JP: "日本",
  KR: "韩国",
  GB: "英国",
  DE: "德国",
  FR: "法国",
  CA: "加拿大",
  AU: "澳大利亚",
};

const builtinGeoRules: GeoCidrRule[] = [
  {
    cidr: "112.96.0.0/16",
    country: "中国",
    province: "广东省",
    city: "广州",
    isp: "中国移动",
    lng: 113.2644,
    lat: 23.1291,
  },
  {
    cidr: "120.235.0.0/16",
    country: "中国",
    province: "广东省",
    city: "广州",
    isp: "中国移动",
    lng: 113.2644,
    lat: 23.1291,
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

let geoRulesCache: GeoCidrRule[] | null = null;

function parseGeoNumber(raw: string | null) {
  if (!raw) return null;
  const value = Number(raw.trim());
  return Number.isFinite(value) ? value : null;
}

function normalizeProvinceName(value: string | null | undefined) {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const regionCode = chinaRegionCodeMap[trimmed.toUpperCase()];
  if (regionCode) return regionCode;
  if (trimmed.endsWith("省") || trimmed.endsWith("市") || trimmed.endsWith("自治区")) {
    return trimmed;
  }
  if (trimmed === "广东") return "广东省";
  if (trimmed === "北京") return "北京市";
  if (trimmed === "上海") return "上海市";
  return trimmed;
}

function normalizeCountryName(value: string | null | undefined) {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return countryAliasMap[trimmed.toUpperCase()] ?? trimmed;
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
        city: typeof item.city === "string" ? item.city : null,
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

export function isGuangdongRegion(location: Pick<SituationGeoLocation, "province" | "city">) {
  if (location.province?.includes("广东")) return true;
  const city = location.city ?? "";
  return guangdongCityKeywords.some((keyword) => city.includes(keyword));
}

export function resolveSituationGeo(input: {
  ip: string | null;
  headers?: HeaderCarrier;
}): SituationGeoLocation {
  const ip = normalizeIp(input.ip);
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

  const headers = input.headers;
  if (headers) {
    const province = normalizeProvinceName(
      headers.get("x-geo-province") ??
        headers.get("x-vercel-ip-country-region") ??
        headers.get("x-region-code"),
    );
    const city =
      headers.get("x-geo-city")?.trim() ||
      headers.get("x-vercel-ip-city")?.trim() ||
      headers.get("x-city-name")?.trim() ||
      null;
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

  const builtinMatched = matchGeoRule(builtinGeoRules, ip);
  if (builtinMatched) {
    return fillCenter({
      country: builtinMatched.country,
      province: builtinMatched.province,
      city: builtinMatched.city,
      isp: builtinMatched.isp,
      lng: builtinMatched.lng,
      lat: builtinMatched.lat,
      source: "builtin_cidr",
    });
  }

  const rules = parseGeoRulesFromEnv();
  const matched = matchGeoRule(rules, ip);
  if (matched) {
    return fillCenter({
      country: matched.country,
      province: matched.province,
      city: matched.city,
      isp: matched.isp,
      lng: matched.lng,
      lat: matched.lat,
      source: "cidr_map",
    });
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
}) {
  const persisted = fillCenter({
    country: normalizeCountryName(input.country),
    province: normalizeProvinceName(input.province),
    city: input.city?.trim() || null,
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
