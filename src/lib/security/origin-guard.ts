import {
  isValidCsrfPair,
  readCsrfCookieToken,
  readCsrfHeaderToken,
} from "@/lib/security/csrf";

import { requiresCsrfProtection } from "@/lib/security/csrf-shared";

function safeOrigin(raw: string | null | undefined) {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
}

function resolveAllowedOrigins(request: Request) {
  const allowed = new Set<string>();
  const fromEnv = [
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.AUTH_URL,
    process.env.WEB_TRUSTED_ORIGIN,
  ];

  for (const candidate of fromEnv) {
    const normalized = safeOrigin(candidate);
    if (normalized) {
      allowed.add(normalized);
    }
  }

  // Split deployment pins browser authority; never grant an origin from supplied forwarding headers.
  if (process.env.WEB_TRUSTED_ORIGIN) return allowed;

  const requestOrigin = safeOrigin(request.url);
  if (requestOrigin) {
    allowed.add(requestOrigin);
  }

  const forwardedOrigin = resolveForwardedOrigin(request.headers);
  if (forwardedOrigin) {
    allowed.add(forwardedOrigin);
  }

  const hostOrigin = resolveHostOrigin(request.headers, request.url);
  if (hostOrigin) {
    allowed.add(hostOrigin);
  }

  return allowed;
}

function firstHeaderValue(raw: string | null) {
  if (!raw) return null;
  const value = raw
    .split(",")[0]
    ?.trim()
    .replace(/^"|"$/g, "");
  return value || null;
}

function resolveForwardedOrigin(headers: Headers) {
  const forwarded = headers.get("forwarded");
  if (forwarded) {
    const protoMatch = forwarded.match(/proto=("[^"]+"|[^;,\s]+)/i);
    const hostMatch = forwarded.match(/host=("[^"]+"|[^;,\s]+)/i);
    const proto = protoMatch?.[1]?.replace(/^"|"$/g, "");
    const host = hostMatch?.[1]?.replace(/^"|"$/g, "");
    const origin = safeOriginFromParts(proto, host);
    if (origin) {
      return origin;
    }
  }

  const proto = firstHeaderValue(headers.get("x-forwarded-proto"));
  const host = firstHeaderValue(headers.get("x-forwarded-host"));
  return safeOriginFromParts(proto, host);
}

function resolveHostOrigin(headers: Headers, requestUrl: string) {
  const host = firstHeaderValue(headers.get("host"));
  if (!host) return null;

  try {
    const url = new URL(requestUrl);
    return safeOriginFromParts(url.protocol.replace(/:$/, ""), host);
  } catch {
    return null;
  }
}

function safeOriginFromParts(
  protocol: string | null | undefined,
  host: string | null | undefined,
) {
  if (!protocol || !host) return null;
  const normalizedProtocol = protocol.replace(/:$/, "").trim().toLowerCase();
  if (!normalizedProtocol) return null;
  return safeOrigin(`${normalizedProtocol}://${host.trim()}`);
}

export function assertSameOrigin(request: Request) {
  const method = request.method.toUpperCase();
  if (!requiresCsrfProtection(method)) {
    return;
  }

  const allowedOrigins = resolveAllowedOrigins(request);
  const origin = safeOrigin(request.headers.get("origin"));
  if (origin && allowedOrigins.has(origin)) {
    const cookieToken = readCsrfCookieToken(request.headers.get("cookie"));
    const headerToken = readCsrfHeaderToken(request.headers);
    if (!isValidCsrfPair(headerToken, cookieToken)) {
      throw new Error("Invalid CSRF token");
    }
    return;
  }

  const referer = request.headers.get("referer");
  const refererOrigin = safeOrigin(referer);
  if (refererOrigin && allowedOrigins.has(refererOrigin)) {
    const cookieToken = readCsrfCookieToken(request.headers.get("cookie"));
    const headerToken = readCsrfHeaderToken(request.headers);
    if (!isValidCsrfPair(headerToken, cookieToken)) {
      throw new Error("Invalid CSRF token");
    }
    return;
  }

  throw new Error("Invalid request origin");
}
