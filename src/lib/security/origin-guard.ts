import {
  isValidCsrfPair,
  readCsrfCookieToken,
  readCsrfHeaderToken,
} from "@/lib/security/csrf";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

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
  ];

  for (const candidate of fromEnv) {
    const normalized = safeOrigin(candidate);
    if (normalized) {
      allowed.add(normalized);
    }
  }

  const requestOrigin = safeOrigin(request.url);
  if (requestOrigin) {
    allowed.add(requestOrigin);
  }

  return allowed;
}

export function assertSameOrigin(request: Request) {
  const method = request.method.toUpperCase();
  if (READ_METHODS.has(method)) {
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
