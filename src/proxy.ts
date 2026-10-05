import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { resolveCurrentSessionUser } from "@/lib/auth/session";
import { canAccessDashboard } from "@/lib/auth/authorization";
import { secureResponse } from "@/lib/security/response-headers";
import { applyTrustedGatewayHeaders } from "@/lib/security/gateway-trust";

import { CSRF_COOKIE_NAME, createCsrfToken } from "@/lib/security/csrf";
import { isLocalIp, resolveClientIpFromHeaders } from "@/lib/security/ip-utils";
import { safeEmitSecurityEvent } from "@/lib/security/security-event";
import { isGuangdongRegion, resolveSituationGeo } from "@/lib/security/situation-geo";
import { evaluateSituationAccessDecision } from "@/lib/security/situation-policy";
import {
  checkIpWhitelisted,
  createAccessLog,
  getAccessPolicy,
} from "@/server/repositories/security-situation-repository";

const SKIP_PATH_PREFIXES = ["/_next", "/favicon.ico", "/robots.txt", "/sitemap.xml"];

function shouldSkip(pathname: string) {
  if (SKIP_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return true;
  }
  if (pathname.startsWith("/errors/forbidden")) {
    return true;
  }
  return false;
}

function isApiPath(pathname: string) {
  return pathname.startsWith("/api/");
}

function ensureCsrfCookie(request: NextRequest, response: NextResponse) {
  // Forwarded responses retain the route's cache policy (in particular SSE no-transform).
  // Only responses terminated by this proxy need a cache policy here.
  secureResponse(response, response.status >= 300 ? "privateNoStore" : undefined);
  if (request.nextUrl.pathname.startsWith("/api/portal/")) return response;
  if (request.cookies.get(CSRF_COOKIE_NAME)?.value) {
    return response;
  }

  response.cookies.set(CSRF_COOKIE_NAME, createCsrfToken(), {
    httpOnly: false,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
  });
  return response;
}

function shouldRecordAccessLog(request: NextRequest, pathname: string, blocked: boolean) {
  if (blocked) return true;
  if (request.method !== "GET") return false;
  if (isApiPath(pathname)) return false;

  const purpose = request.headers.get("purpose") ?? request.headers.get("sec-purpose") ?? "";
  if (purpose.toLowerCase().includes("prefetch")) {
    return false;
  }
  if (request.headers.has("next-router-prefetch") || request.headers.has("x-middleware-prefetch")) {
    return false;
  }

  const accept = request.headers.get("accept") ?? "";
  return accept.includes("text/html");
}

export async function proxy(request: NextRequest) {
  if (!applyTrustedGatewayHeaders(request.headers)) {
    return secureResponse(NextResponse.json({ message: "Trusted gateway required." }, { status: 403 }), "privateNoStore");
  }
  const pathname = request.nextUrl.pathname;
  const publicPortal = pathname.startsWith("/api/portal/");
  if (pathname === "/_next/image") {
    const source = request.nextUrl.searchParams.get("url");
    if (source) {
      try {
        const path = new URL(source, request.url).pathname;
        if (path === "/api/uploads" || path.startsWith("/api/portal/") || path.startsWith("/uploads/")) {
          return secureResponse(NextResponse.json({ message: "Use the authorized asset delivery URL." }, { status: 400 }), "privateNoStore");
        }
      } catch { return secureResponse(NextResponse.json({ message: "Invalid image URL." }, { status: 400 }), "privateNoStore"); }
    }
  }
  if (pathname === "/login") {
    return ensureCsrfCookie(
      request,
      NextResponse.redirect(new URL("/sign-in", request.url)),
    );
  }
  if (pathname === "/register") {
    return ensureCsrfCookie(
      request,
      NextResponse.redirect(new URL("/sign-up", request.url)),
    );
  }

  if (shouldSkip(pathname)) {
    return ensureCsrfCookie(request, NextResponse.next({ request: { headers: request.headers } }));
  }

  const detectedIp = resolveClientIpFromHeaders(request.headers);
  const fallbackIp = request.nextUrl.hostname === "localhost" ? "127.0.0.1" : null;
  const ip = detectedIp ?? fallbackIp;
  const geo = resolveSituationGeo({ ip, headers: request.headers });

  const [policy, token] = await Promise.all([
    getAccessPolicy(),
    publicPortal ? Promise.resolve(null) : getToken({ req: request, secret: process.env.AUTH_SECRET }).catch(() => null),
  ]);

  const userId =
    typeof token?.uid === "string"
      ? token.uid
      : typeof token?.sub === "string"
        ? token.sub
        : null;
  const currentUser = userId ? await resolveCurrentSessionUser(userId).catch(() => undefined) : undefined;
  const role = currentUser?.role ?? null;
  const isAdmin = currentUser ? canAccessDashboard(currentUser) : false;
  const whitelistMatched = ip ? await checkIpWhitelisted(ip, new Date(), publicPortal) : false;
  const decision = evaluateSituationAccessDecision({
    country: geo.country,
    province: geo.province,
    isWhitelisted: whitelistMatched,
    isAdmin,
    isLocalIp: isLocalIp(ip),
    policy: policy.config,
  });
  const isGuangdong = isGuangdongRegion(geo);

  try {
    if (ip && shouldRecordAccessLog(request, pathname, !decision.allowed)) {
      await createAccessLog({
        ip,
        country: geo.country,
        province: geo.province,
        city: geo.city,
        isp: geo.isp,
        path: pathname,
        method: request.method,
        userAgent: request.headers.get("user-agent"),
        referer: request.headers.get("referer"),
        isGuangdong,
        isWhitelisted: whitelistMatched,
        isBlocked: !decision.allowed,
        riskLevel: decision.riskLevel,
        reason: decision.reason,
        userId,
        metadata: {
          role,
          geo_source: geo.source,
          lng: geo.lng,
          lat: geo.lat,
        },
      });
    }

    if (ip && !decision.allowed) {
      await safeEmitSecurityEvent({
        source: "middleware",
        eventType: "security.proxy.blocked",
        severity: decision.riskLevel,
        ip,
        userId,
        method: request.method,
        path: pathname,
        status: 403,
        userAgent: request.headers.get("user-agent"),
        origin: request.headers.get("origin"),
        referer: request.headers.get("referer"),
        ruleId: "regional_access_policy",
        ruleMessage: decision.reason,
        metadata: {
          role,
          country: geo.country,
          province: geo.province,
          city: geo.city,
          isWhitelisted: whitelistMatched,
          allowProvinces: policy.config.allowProvinces,
        },
      });
    }
  } catch (error) {
    console.error("[proxy] failed to write access log:", error);
  }

  if (decision.allowed) {
    return ensureCsrfCookie(request, NextResponse.next({ request: { headers: request.headers } }));
  }

  if (isApiPath(pathname)) {
    const response = NextResponse.json(
      {
        message: "访问已被地域访问策略拦截",
        reason: decision.reason,
      },
      { status: 403 },
    );
    return ensureCsrfCookie(request, response);
  }

  const blockedUrl = new URL("/errors/forbidden", request.url);
  blockedUrl.searchParams.set("mode", "regional-policy");
  if (ip) blockedUrl.searchParams.set("ip", ip);
  if (geo.province) blockedUrl.searchParams.set("province", geo.province);
  if (geo.city) blockedUrl.searchParams.set("city", geo.city);
  blockedUrl.searchParams.set("path", pathname);
  return ensureCsrfCookie(
    request,
    NextResponse.redirect(blockedUrl, { status: 307 }),
  );
}

export const config = {
  matcher: [
    "/:path*",
  ],
};
