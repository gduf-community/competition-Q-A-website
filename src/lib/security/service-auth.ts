import { createHash, timingSafeEqual } from "node:crypto";

/** Authenticate the Web service before session, geo or database work. */
export function hasValidServiceToken(headers: Headers, token = process.env.API_SERVICE_TOKEN) {
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(headers.get("authorization") ?? ""), digest("Bearer " + token));
}
