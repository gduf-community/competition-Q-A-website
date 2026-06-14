import { NextResponse } from "next/server";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { withApiGuard } from "@/lib/security/api-guard";
import { safeEmitSecurityEventFromRequest } from "@/lib/security/security-event";
import { updateSecurityAlertStatus } from "@/server/repositories/security-repository";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:security:alerts:resolve",
      auth: true,
      rateLimit: {
        namespace: "api:admin:security:alerts:resolve",
        limit: 20,
        windowMs: 60_000,
        message: "告警处置操作过于频繁，请稍后再试。",
      },
      permission(sessionUser) {
        if (!canManageSecurityCenter(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await context.params;
      const alert = await updateSecurityAlertStatus({
        id,
        status: "resolved",
        actorUserId: sessionUser.id ?? null,
      });

      if (!alert) {
        return NextResponse.json({ message: "告警不存在" }, { status: 404 });
      }

      await safeEmitSecurityEventFromRequest(guardedRequest, {
        source: "admin",
        eventType: "security.alert.resolve",
        severity: "medium",
        userId: sessionUser.id ?? null,
        metadata: {
          alertId: id,
          actorRole: sessionUser.role,
        },
      });

      return NextResponse.json({ alert });
    },
  );
}
