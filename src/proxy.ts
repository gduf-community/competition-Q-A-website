import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";

import { isLocalIp, resolveClientIpFromHeaders } from "@/lib/security/ip-utils";
import { safeEmitSecurityEvent } from "@/lib/security/security-event";
import { evaluateSituationAccessDecision } from "@/lib/security/situation-policy";
import { isGuangdongRegion, resolveSituationGeo } from "@/lib/security/situation-geo";
import {
  checkIpWhitelisted,
  createAccessLog,
  getAccessPolicy,
} from "@/server/repositories/security-situation-repository";

const ADMIN_ROLES = new Set([
  "super_admin",
  "business_admin",
  "competition_admin",
  "analytics_viewer",
  "supervisor",
  "security_admin",
  "temporary_admin",
]);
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
  const pathname = request.nextUrl.pathname;
  if (pathname === "/login") {
    return NextResponse.redirect(new URL("/sign-in", request.url));
  }
  if (pathname === "/register") {
    return NextResponse.redirect(new URL("/sign-up", request.url));
  }

  if (shouldSkip(pathname)) {
    return NextResponse.next();
  }

  const detectedIp = resolveClientIpFromHeaders(request.headers);
  const fallbackIp = request.nextUrl.hostname === "localhost" ? "127.0.0.1" : null;
  const ip = detectedIp ?? fallbackIp;
  const geo = resolveSituationGeo({ ip, headers: request.headers });

  const [policy, token] = await Promise.all([
    getAccessPolicy(),
    getToken({ req: request, secret: process.env.AUTH_SECRET }).catch(() => null),
  ]);

  const role = typeof token?.role === "string" ? token.role : null;
  const userId =
    typeof token?.uid === "string"
      ? token.uid
      : typeof token?.sub === "string"
        ? token.sub
        : null;
  const isAdmin = role ? ADMIN_ROLES.has(role) : false;
  const whitelistMatched = ip ? await checkIpWhitelisted(ip) : false;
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
    return NextResponse.next();
  }

  if (isApiPath(pathname)) {
    return NextResponse.json(
      {
        message: "访问已被地域访问策略拦截",
        reason: decision.reason,
      },
      { status: 403 },
    );
  }

  const blockedUrl = new URL("/errors/forbidden", request.url);
  blockedUrl.searchParams.set("mode", "regional-policy");
  if (ip) blockedUrl.searchParams.set("ip", ip);
  if (geo.province) blockedUrl.searchParams.set("province", geo.province);
  if (geo.city) blockedUrl.searchParams.set("city", geo.city);
  blockedUrl.searchParams.set("path", pathname);
  return NextResponse.redirect(blockedUrl, { status: 307 });
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|.*\\.[^/]+$).*)",
  ],
};
