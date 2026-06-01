import { NextResponse } from "next/server";
import { z } from "zod";

import { canAccessDashboard } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { safeEmitSecurityEvent, resolveClientIp } from "@/lib/security/security-event";

const bodySchema = z.object({
  source: z.string().trim().min(1).max(64),
  eventType: z.string().trim().min(1).max(120),
  severity: z.string().trim().min(1).max(16).optional(),
  ip: z.string().trim().max(128).optional().nullable(),
  userId: z.string().trim().max(64).optional().nullable(),
  method: z.string().trim().max(12).optional().nullable(),
  path: z.string().trim().max(255).optional().nullable(),
  status: z.number().int().min(100).max(599).optional().nullable(),
  userAgent: z.string().trim().max(2048).optional().nullable(),
  requestId: z.string().trim().max(80).optional().nullable(),
  origin: z.string().trim().max(255).optional().nullable(),
  referer: z.string().trim().max(255).optional().nullable(),
  ruleId: z.string().trim().max(120).optional().nullable(),
  ruleMessage: z.string().trim().max(2000).optional().nullable(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  raw: z.record(z.string(), z.unknown()).optional(),
});

function canUseInternalKey(request: Request) {
  const configured = process.env.SECURITY_EVENT_API_KEY?.trim();
  if (!configured) return false;
  const fromHeader = request.headers.get("x-security-event-key")?.trim();
  return Boolean(fromHeader && fromHeader === configured);
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);

    if (!canUseInternalKey(request)) {
      const sessionUser = await getSessionUser();
      if (!canAccessDashboard(sessionUser.role)) {
        return NextResponse.json({ message: "无权写入安全事件" }, { status: 403 });
      }
    }

    const body = bodySchema.parse(await request.json());
    const requestPath = new URL(request.url).pathname;

    await safeEmitSecurityEvent({
      source: body.source,
      eventType: body.eventType,
      severity: body.severity,
      ip: body.ip ?? resolveClientIp(request),
      userId: body.userId ?? null,
      method: body.method ?? request.method,
      path: body.path ?? requestPath,
      status: body.status ?? null,
      userAgent: body.userAgent ?? request.headers.get("user-agent"),
      requestId: body.requestId ?? request.headers.get("x-request-id"),
      origin: body.origin ?? request.headers.get("origin"),
      referer: body.referer ?? request.headers.get("referer"),
      ruleId: body.ruleId ?? null,
      ruleMessage: body.ruleMessage ?? null,
      metadata: body.metadata ?? {},
      raw: body.raw ?? {},
    });

    return NextResponse.json({ ok: true }, { status: 202 });
  } catch (error) {
    if (error instanceof z.ZodError) {
      const message = error.issues.map((item) => item.message).join("；");
      return NextResponse.json({ message }, { status: 400 });
    }
    console.error("[security/events/server] failed:", error);
    return NextResponse.json({ message: "写入安全事件失败" }, { status: 500 });
  }
}
