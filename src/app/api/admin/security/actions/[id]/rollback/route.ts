import { NextResponse } from "next/server";
import { z } from "zod";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { withApiGuard } from "@/lib/security/api-guard";
import { safeEmitSecurityEventFromRequest } from "@/lib/security/security-event";
import {
  createSecurityActionReceipt,
  getSecurityActionById,
  updateSecurityAction,
} from "@/server/repositories/security-repository";

const bodySchema = z.object({
  detail: z.string().trim().max(2000).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:security:actions:rollback",
      auth: true,
      rateLimit: {
        namespace: "api:admin:security:actions:rollback",
        limit: 10,
        windowMs: 60_000,
        message: "回滚安全动作过于频繁，请稍后再试。",
      },
      permission(sessionUser) {
        if (!canManageSecurityCenter(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
        if (error instanceof z.ZodError) {
          const message = error.issues.map((item) => item.message).join("；");
          return NextResponse.json({ message }, { status: 400 });
        }
        return NextResponse.json({ message: "回滚动作失败" }, { status: 500 });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await context.params;
      const action = await getSecurityActionById(id);
      if (!action) {
        return NextResponse.json({ message: "动作不存在" }, { status: 404 });
      }
      if (action.status === "rolled_back") {
        return NextResponse.json({ message: "动作已回滚" }, { status: 409 });
      }

      const body = bodySchema.parse(await guardedRequest.json());
      const updated = await updateSecurityAction({
        id: action.id,
        status: "rolled_back",
        metadata: {
          ...(action.metadata ?? {}),
          rollback_by: sessionUser.id,
          rollback_at: new Date().toISOString(),
        },
      });
      if (!updated) {
        return NextResponse.json({ message: "动作不存在" }, { status: 404 });
      }

      const receipt = await createSecurityActionReceipt({
        actionId: action.id,
        executor: "application",
        status: "rolled_back",
        detail: body.detail ?? "manual rollback",
        raw: {
          actorUserId: sessionUser.id,
          actorRole: sessionUser.role,
        },
      });

      await safeEmitSecurityEventFromRequest(guardedRequest, {
        source: "admin",
        eventType: "security.action.rollback",
        severity: "medium",
        userId: sessionUser.id!,
        metadata: {
          actionId: action.id,
          actionType: action.actionType,
          targetType: action.targetType,
          targetValue: action.targetValue,
        },
      });

      return NextResponse.json({ action: updated, receipt });
    },
  );
}
