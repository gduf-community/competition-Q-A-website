import { isIP } from "node:net";

interface HeaderCarrier {
  get(name: string): string | null;
}

const CLIENT_IP_HEADERS = [
  "cf-connecting-ip",
  "true-client-ip",
  "x-client-ip",
  "x-forwarded-for",
  "x-real-ip",
] as const;

function stripPort(ip: string) {
  if (ip.startsWith("[") && ip.includes("]")) {
    const end = ip.indexOf("]");
    return ip.slice(1, end);
  }

  const colonCount = ip.split(":").length - 1;
  if (colonCount === 1 && ip.includes(".")) {
    return ip.split(":")[0];
  }

  return ip;
}

export function normalizeIp(input: string | null | undefined) {
  if (!input) return null;

  const first = input.split(",")[0]?.trim();
  if (!first) return null;

  let normalized = stripPort(first).trim().replace(/^::ffff:/i, "");
  const zoneIndex = normalized.indexOf("%");
  if (zoneIndex > 0) {
    normalized = normalized.slice(0, zoneIndex);
  }
  return normalized || null;
}

/** A single validated host address, canonical across IPv6 spellings and mapped IPv4. */
export function normalizeValidIp(input: string | null | undefined): string | null {
  if (!input || input.includes(",") || input.includes("%")) return null;
  const value = input.trim();
  const family = isIP(value);
  if (!family) return null;
  if (family === 4) return value;
  const canonical = new URL(`http://[${value}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(canonical);
  if (mapped) {
    const high = parseInt(mapped[1], 16), low = parseInt(mapped[2], 16);
    return `${high >>> 8}.${high & 255}.${low >>> 8}.${low & 255}`;
  }
  return canonical;
}

/** Conservative public unicast allowlist for third-party disclosure. */
export function isPublicGeoIp(input: string | null | undefined) {
  const ip = normalizeValidIp(input);
  if (!ip) return false;
  if (isIP(ip) === 4) {
    return ![
      "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
      "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
      "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
      "203.0.113.0/24", "224.0.0.0/3",
    ].some(cidr => cidrContainsIp(cidr, ip));
  }
  const first = parseInt(ip.split(":")[0], 16);
  if (!Number.isFinite(first) || first < 0x2000 || first > 0x3fff) return false;
  const second = parseInt(ip.split(":")[1] || "0", 16);
  return !(first === 0x2001 && (second < 0x200 || second === 0xdb8)) &&
    first !== 0x2002 && !(first === 0x3fff && second < 0x1000);
}

export function resolveClientIpFromHeaders(headers: HeaderCarrier) {
  // Split transport publishes exactly one canonical IP. Other client/provider headers are untrusted.
  if (process.env.WEB_TRUSTED_ORIGIN) {
    const raw = headers.get("x-forwarded-for")?.trim();
    return normalizeValidIp(raw);
  }
  for (const header of CLIENT_IP_HEADERS) {
    const raw = headers.get(header);
    const normalized = normalizeIp(raw);
    if (normalized) {
      return normalized;
    }
  }
  return null;
}

export function isValidIpv4(ip: string) {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  return parts.every((item) => {
    if (!/^\d+$/.test(item)) return false;
    const value = Number(item);
    return value >= 0 && value <= 255;
  });
}

export function ipv4ToNumber(ip: string) {
  if (!isValidIpv4(ip)) return null;
  const [a, b, c, d] = ip.split(".").map((item) => Number(item));
  return (((a << 24) | (b << 16) | (c << 8) | d) >>> 0);
}

export function cidrContainsIp(cidr: string, ip: string) {
  const normalizedIp = normalizeIp(ip);
  if (!normalizedIp || !isValidIpv4(normalizedIp)) return false;

  const trimmed = cidr.trim();
  if (!trimmed) return false;

  const slashIdx = trimmed.indexOf("/");
  const network = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx);
  const prefixRaw = slashIdx === -1 ? "32" : trimmed.slice(slashIdx + 1);
  const prefix = Number(prefixRaw);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;

  const ipNum = ipv4ToNumber(normalizedIp);
  const networkNum = ipv4ToNumber(network);
  if (ipNum === null || networkNum === null) return false;

  const mask = prefix === 0 ? 0 : ((~0 << (32 - prefix)) >>> 0);
  return (ipNum & mask) === (networkNum & mask);
}

export function normalizeCidrInput(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (trimmed.includes("/")) {
    const [ip, prefixRaw] = trimmed.split("/");
    const prefix = Number(prefixRaw);
    if (!isValidIpv4(ip) || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
      return null;
    }
    return `${ip}/${prefix}`;
  }

  if (!isValidIpv4(trimmed)) return null;
  return `${trimmed}/32`;
}

export function isPrivateIpv4(ip: string) {
  const num = ipv4ToNumber(ip);
  if (num === null) return false;

  const inRange = (start: string, end: string) => {
    const startNum = ipv4ToNumber(start);
    const endNum = ipv4ToNumber(end);
    if (startNum === null || endNum === null) return false;
    return num >= startNum && num <= endNum;
  };

  return (
    inRange("10.0.0.0", "10.255.255.255") ||
    inRange("172.16.0.0", "172.31.255.255") ||
    inRange("192.168.0.0", "192.168.255.255") ||
    inRange("127.0.0.0", "127.255.255.255") ||
    inRange("169.254.0.0", "169.254.255.255")
  );
}

export function isLocalIp(ip: string | null | undefined) {
  if (!ip) return false;
  const normalized = normalizeIp(ip);
  if (!normalized) return false;
  const lower = normalized.toLowerCase();
  if (lower === "::1" || lower === "localhost") return true;
  if (isValidIpv4(normalized) && isPrivateIpv4(normalized)) return true;
  return lower.startsWith("fc") || lower.startsWith("fd");
}

export function maskIp(ip: string | null | undefined) {
  if (!ip) return "-";
  const normalized = normalizeIp(ip);
  if (!normalized) return "-";

  if (isValidIpv4(normalized)) {
    const [a, b] = normalized.split(".");
    return `${a}.${b}.*.*`;
  }

  const segments = normalized.split(":").filter(Boolean);
  if (segments.length >= 2) {
    return `${segments[0]}:${segments[1]}:*:*`;
  }
  return normalized;
}
