import { NextResponse } from "next/server";

export const PRIVATE_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  Expires: "0",
} as const;

export function withPrivateNoStoreHeaders(
  init: ResponseInit = {},
): ResponseInit {
  const headers = new Headers(init.headers);
  for (const [key, value] of Object.entries(PRIVATE_NO_STORE_HEADERS)) {
    headers.set(key, value);
  }

  return {
    ...init,
    headers,
  };
}

export function jsonWithPrivateNoStore(
  body: unknown,
  init: ResponseInit = {},
) {
  return NextResponse.json(body, withPrivateNoStoreHeaders(init));
}
