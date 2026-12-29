import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { resolveCurrentSessionUser } from "@/lib/auth/operator-session";
import { canAccessDashboard } from "@/lib/auth/authorization";
import { secureResponse } from "@/lib/security/response-headers";
import { hasValidServiceToken } from "@/lib/security/service-auth";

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

function ensureCsrfCookie(request: NextRequest, response: NextResponse) {
  // Forwarded responses retain the route's cache policy (in particular SSE no-transform).
  // Only responses terminated by this proxy need a cache policy here.
  secureResponse(response, response.status >= 300 ? "privateNoStore" : undefined);
  const path=request.nextUrl.pathname;
  const publicRead = ["GET","HEAD"].includes(request.method) &&
    (["/api/portal/assets","/api/homepage","/api/competitions","/api/hall-of-fame","/api/awards"].includes(path) || /^\/api\/clubs\/[^/]+(?:\/contents(?:\/[^/]+)?)?$/.test(path));
  if (publicRead || request.cookies.get(CSRF_COOKIE_NAME)?.value) {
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
  if (pathname !== "/api/web/access") return false;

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

export async function transportGuard(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  // Infrastructure probe has no business data; readiness checks its own DB access.
  if (pathname === "/api/health") return secureResponse(NextResponse.next(), "privateNoStore");
  if (!hasValidServiceToken(request.headers)) {
    return secureResponse(NextResponse.json({ code: "UNTRUSTED_SERVICE" }, { status: 403 }), "privateNoStore");
  }
  if (process.env.WEB_TRUSTED_ORIGIN) {
    const web = new URL(process.env.WEB_TRUSTED_ORIGIN);
    if (request.headers.get("x-forwarded-host") !== web.host ||
        request.headers.get("x-forwarded-proto") !== web.protocol.slice(0, -1) ||
        !resolveClientIpFromHeaders(request.headers)) {
      return secureResponse(NextResponse.json({code: "UNTRUSTED_TRANSPORT"}, {status: 403}), "privateNoStore");
    }
  }
  const detectedIp = resolveClientIpFromHeaders(request.headers);
  const fallbackIp = request.nextUrl.hostname === "localhost" ? "127.0.0.1" : null;
  const ip = detectedIp ?? fallbackIp;
  const geo = resolveSituationGeo({ ip, headers: request.headers, includeIsp: false });

  const cookieName = process.env.NODE_ENV === "production" ? "__Secure-authjs.session-token" : "authjs.session-token";
  const [policy, token] = await Promise.all([
    getAccessPolicy(),
    getToken({ req: request, secret: process.env.AUTH_SECRET, cookieName, salt: cookieName }).catch(() => null),
  ]);

  const userId =
    typeof token?.uid === "string"
      ? token.uid
      : typeof token?.sub === "string"
        ? token.sub
        : null;
  const whitelistMatched = ip ? await checkIpWhitelisted(ip) : false;
  const decisionInput = {
    country: geo.country,
    province: geo.province,
    isWhitelisted: whitelistMatched,
    isLocalIp: isLocalIp(ip),
    policy: policy.config,
  };
  const regionalDecision = evaluateSituationAccessDecision({ ...decisionInput, isAdmin: false });
  // Current roles are needed for an admin bypass or a persisted role-bearing log.
  // Ordinary allowed requests leave their independent business authorization intact.
  const needsIdentity = (!regionalDecision.allowed && policy.config.adminBypass) ||
    shouldRecordAccessLog(request, pathname, !regionalDecision.allowed);
  const currentUser = needsIdentity && userId
    ? await resolveCurrentSessionUser(userId, token?.sessionVersion ?? 0).catch(() => undefined) : undefined;
  const role = currentUser?.role ?? null;
  const decision = currentUser
    ? evaluateSituationAccessDecision({ ...decisionInput, isAdmin: canAccessDashboard(currentUser) })
    : regionalDecision;
  const isGuangdong = isGuangdongRegion(geo);

  try {
    if (ip && shouldRecordAccessLog(request, pathname, !decision.allowed)) {
      // Preserve full persisted geography/ISP/source only for an actual log consumer.
      const logGeo = resolveSituationGeo({ ip, headers: request.headers });
      await createAccessLog({
        ip,
        country: logGeo.country,
        province: logGeo.province,
        city: logGeo.city,
        isp: logGeo.isp,
        path: pathname === "/api/web/access" ? new URL(request.url).searchParams.get("path")?.slice(0, 255) ?? pathname : pathname,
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
          geo_source: logGeo.source,
          lng: logGeo.lng,
          lat: logGeo.lat,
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
    return ensureCsrfCookie(request, NextResponse.next());
  }

  const response = NextResponse.json(
    {
      message: "访问已被地域访问策略拦截",
      reason: decision.reason,
    },
    { status: 403 },
  );
  return ensureCsrfCookie(request, response);
}
