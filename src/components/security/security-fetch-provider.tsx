"use client";

import { useEffect } from "react";

import {
  CSRF_COOKIE_NAME,
  CSRF_HEADER_NAME,
  readCookieValue,
  requiresCsrfProtection,
} from "@/lib/security/csrf-shared";

const FETCH_PATCHED_FLAG = "__competitionCsrfFetchPatched";

function resolveRequestMethod(input: RequestInfo | URL, init?: RequestInit) {
  if (init?.method) {
    return init.method.toUpperCase();
  }

  if (typeof Request !== "undefined" && input instanceof Request) {
    return input.method.toUpperCase();
  }

  return "GET";
}

function resolveRequestUrl(input: RequestInfo | URL) {
  if (typeof input === "string") {
    return input;
  }

  if (input instanceof URL) {
    return input.toString();
  }

  if (typeof Request !== "undefined" && input instanceof Request) {
    return input.url;
  }

  return String(input);
}

function isSameOriginUrl(input: RequestInfo | URL) {
  try {
    const target = new URL(resolveRequestUrl(input), window.location.href);
    return target.origin === window.location.origin;
  } catch {
    return false;
  }
}

function buildHeaders(initHeaders: HeadersInit | undefined) {
  return new Headers(initHeaders ?? {});
}

export function SecurityFetchProvider() {
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.fetch !== "function") {
      return;
    }

    const fetchWithFlag = window.fetch as typeof window.fetch & {
      [FETCH_PATCHED_FLAG]?: boolean;
    };
    if (fetchWithFlag[FETCH_PATCHED_FLAG]) {
      return;
    }

    const originalFetch = window.fetch.bind(window);
    const patchedFetch: typeof window.fetch = async (input, init) => {
      const method = resolveRequestMethod(input, init);
      if (!requiresCsrfProtection(method) || !isSameOriginUrl(input)) {
        return originalFetch(input, init);
      }

      const csrfToken = readCookieValue(document.cookie, CSRF_COOKIE_NAME);
      if (!csrfToken) {
        return originalFetch(input, init);
      }

      const nextInit: RequestInit = { ...(init ?? {}) };
      const nextHeaders = buildHeaders(init?.headers);
      if (!nextHeaders.has(CSRF_HEADER_NAME)) {
        nextHeaders.set(CSRF_HEADER_NAME, csrfToken);
      }
      nextInit.headers = nextHeaders;

      return originalFetch(input, nextInit);
    };

    (patchedFetch as typeof patchedFetch & { [FETCH_PATCHED_FLAG]?: boolean })[
      FETCH_PATCHED_FLAG
    ] = true;
    window.fetch = patchedFetch;

    return () => {
      window.fetch = originalFetch;
    };
  }, []);

  return null;
}
