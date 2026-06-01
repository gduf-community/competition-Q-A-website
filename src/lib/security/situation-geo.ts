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
  source: "local" | "header" | "cidr_map" | "unknown";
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
  if (trimmed.endsWith("省") || trimmed.endsWith("市") || trimmed.endsWith("自治区")) {
    return trimmed;
  }
  if (trimmed === "广东") return "广东省";
  if (trimmed === "北京") return "北京市";
  if (trimmed === "上海") return "上海市";
  return trimmed;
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
        country: typeof item.country === "string" ? item.country : null,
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
    const province = normalizeProvinceName(headers.get("x-geo-province"));
    const city = headers.get("x-geo-city")?.trim() || null;
    const country =
      headers.get("x-geo-country")?.trim() ||
      headers.get("cf-ipcountry")?.trim() ||
      null;
    const isp = headers.get("x-geo-isp")?.trim() || null;
    const lng = parseGeoNumber(headers.get("x-geo-lng"));
    const lat = parseGeoNumber(headers.get("x-geo-lat"));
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

  const rules = parseGeoRulesFromEnv();
  const matched = rules.find((rule) => cidrContainsIp(rule.cidr, ip));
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

export function resolveGeoCenter(input: { province?: string | null; city?: string | null }) {
  const city = input.city ?? "";
  const matchedCity = Object.keys(cityCenterMap).find((item) => city.includes(item));
  if (matchedCity) {
    return cityCenterMap[matchedCity];
  }
  if (input.province && provinceCenterMap[input.province]) {
    return provinceCenterMap[input.province];
  }
  return null;
}
