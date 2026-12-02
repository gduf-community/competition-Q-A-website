import { NextResponse } from "next/server";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { withApiGuard } from "@/lib/security/api-guard";
import { safeEmitSecurityEventFromRequest } from "@/lib/security/security-event";
import { updateSecurityAlertStatus } from "@/server/repositories/security-repository";

const transitions = {
  ack: { status: "ack", rateLimitMessage: "告警确认操作过于频繁，请稍后再试。" },
  ignore: { status: "ignored", rateLimitMessage: "告警忽略操作过于频繁，请稍后再试。" },
  resolve: { status: "resolved", rateLimitMessage: "告警处置操作过于频繁，请稍后再试。" },
} as const;

export type AlertRouteContext = { params: Promise<{ id: string }> };

export function changeAlertStatus(
  request: Request,
  context: AlertRouteContext,
  action: keyof typeof transitions,
) {
  const scope = `api:admin:security:alerts:${action}`;
  const { status, rateLimitMessage } = transitions[action];
  return withApiGuard(
    request,
    {
      scope,
      auth: true,
      rateLimit: { namespace: scope, limit: 20, windowMs: 60_000, message: rateLimitMessage },
      permission(sessionUser) {
        if (!canManageSecurityCenter(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await context.params;
      const alert = await updateSecurityAlertStatus({ id, status, actorUserId: sessionUser.id ?? null });
      if (!alert) {
        return NextResponse.json({ message: "告警不存在" }, { status: 404 });
      }

      await safeEmitSecurityEventFromRequest(guardedRequest, {
        source: "admin",
        eventType: `security.alert.${action}`,
        severity: "medium",
        userId: sessionUser.id ?? null,
        metadata: { alertId: id, actorRole: sessionUser.role },
      });
      return NextResponse.json({ alert });
    },
  );
}
