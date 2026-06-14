import { NextResponse } from "next/server";
import { z } from "zod";

import { canAccessDashboard } from "@/lib/auth/authorization";
import { safeEmitSecurityEvent, resolveClientIp } from "@/lib/security/security-event";
import { withApiGuard } from "@/lib/security/api-guard";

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
  return withApiGuard(
    request,
    {
      scope: "api:security:events:server",
      bypassOriginCheck: canUseInternalKey,
      rateLimit: {
        namespace: "api:security:events:server",
        limit: 30,
        windowMs: 60_000,
        message: "安全事件写入过于频繁，请稍后重试。",
      },
      permission(sessionUser) {
        if (canUseInternalKey(request)) {
          return;
        }
        if (!canAccessDashboard(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
        if (error instanceof z.ZodError) {
          const message = error.issues.map((item) => item.message).join("，");
          return NextResponse.json({ message }, { status: 400 });
        }

        console.error("[security/events/server] failed:", error);
        return NextResponse.json(
          { message: "写入安全事件失败，请稍后重试。" },
          { status: 500 },
        );
      },
    },
    async ({ request: guardedRequest }) => {
      const body = bodySchema.parse(await guardedRequest.json());
      const requestPath = new URL(guardedRequest.url).pathname;

      await safeEmitSecurityEvent({
        source: body.source,
        eventType: body.eventType,
        severity: body.severity,
        ip: body.ip ?? resolveClientIp(guardedRequest),
        userId: body.userId ?? null,
        method: body.method ?? guardedRequest.method,
        path: body.path ?? requestPath,
        status: body.status ?? null,
        userAgent: body.userAgent ?? guardedRequest.headers.get("user-agent"),
        requestId: body.requestId ?? guardedRequest.headers.get("x-request-id"),
        origin: body.origin ?? guardedRequest.headers.get("origin"),
        referer: body.referer ?? guardedRequest.headers.get("referer"),
        ruleId: body.ruleId ?? null,
        ruleMessage: body.ruleMessage ?? null,
        metadata: body.metadata ?? {},
        raw: body.raw ?? {},
      });

      return NextResponse.json({ ok: true }, { status: 202 });
    },
  );
}
