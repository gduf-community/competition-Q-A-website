import { NextResponse } from "next/server";
import { applyHeaderPolicy, CACHE_HEADERS, getSecurityHeaders, type ResponseCachePolicy } from "@/lib/security/header-policy";

export { PRIVATE_NO_STORE_HEADERS } from "@/lib/security/header-policy";

export function secureResponse<T extends Response>(response: T, cache?: ResponseCachePolicy): T {
  return applyHeaderPolicy(response, process.env.NODE_ENV === "production", cache);
}

export function withSecurityHeaders(init: ResponseInit = {}, cache?: ResponseCachePolicy): ResponseInit {
  const headers = new Headers(init.headers);
  const policy: Record<string, string> = { ...getSecurityHeaders(process.env.NODE_ENV === "production"), ...(cache ? CACHE_HEADERS[cache] : {}) };
  for (const [key, value] of Object.entries(policy)) headers.set(key, value);
  return { ...init, headers };
}

export function withPrivateNoStoreHeaders(
  init: ResponseInit = {},
): ResponseInit {
  return withSecurityHeaders(init, "privateNoStore");
}

export function jsonWithPrivateNoStore(
  body: unknown,
  init: ResponseInit = {},
) {
  return NextResponse.json(body, withPrivateNoStoreHeaders(init));
}
