import { randomBytes, timingSafeEqual } from "node:crypto";

import {
  CSRF_COOKIE_NAME,
  CSRF_HEADER_NAME,
  readCookieValue,
  requiresCsrfProtection,
} from "@/lib/security/csrf-shared";

export { CSRF_COOKIE_NAME, CSRF_HEADER_NAME, requiresCsrfProtection };

export function createCsrfToken() {
  return randomBytes(32).toString("base64url");
}

export function readCsrfCookieToken(cookieHeader: string | null | undefined) {
  if (!cookieHeader) return null;
  return readCookieValue(cookieHeader, CSRF_COOKIE_NAME);
}

export function readCsrfHeaderToken(headers: Headers) {
  return headers.get(CSRF_HEADER_NAME);
}

export function isValidCsrfPair(
  requestToken: string | null | undefined,
  cookieToken: string | null | undefined,
) {
  if (!requestToken || !cookieToken) {
    return false;
  }

  const left = Buffer.from(requestToken, "utf8");
  const right = Buffer.from(cookieToken, "utf8");
  if (left.length !== right.length) {
    return false;
  }

  return timingSafeEqual(left, right);
}
