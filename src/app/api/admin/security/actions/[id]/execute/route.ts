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
import {
  createIpWhitelistEntry,
  deleteIpWhitelistEntry,
} from "@/server/repositories/security-situation-repository";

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
      scope: "api:admin:security:actions:execute",
      auth: true,
      rateLimit: {
        namespace: "api:admin:security:actions:execute",
        limit: 10,
        windowMs: 60_000,
        message: "执行安全动作过于频繁，请稍后再试。",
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
        return NextResponse.json({ message: "执行动作失败" }, { status: 500 });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await context.params;
      const action = await getSecurityActionById(id);
      if (!action) {
        return NextResponse.json({ message: "动作不存在" }, { status: 404 });
      }
      if (action.status !== "pending") {
        return NextResponse.json({ message: "仅待执行动作可以执行。" }, { status: 409 });
      }

      const body = bodySchema.parse(await guardedRequest.json());
      if (action.actionType !== "allow_ip" || action.targetType !== "ip") {
        return NextResponse.json(
          { message: "该安全动作尚未配置真实执行器，未执行任何变更。" },
          { status: 501 },
        );
      }

      const whitelistEntry = await createIpWhitelistEntry({
        ipCidr: action.targetValue,
        remark: `security action ${action.id}: ${action.reason}`.slice(0, 500),
        enabled: true,
        expiresAt:
          action.ttlSeconds && action.ttlSeconds > 0
            ? new Date(Date.now() + action.ttlSeconds * 1000)
            : null,
        createdBy: sessionUser.id!,
      });
      const mergedMetadata: Record<string, unknown> = {
        ...(action.metadata ?? {}),
        whitelist_entry_id: whitelistEntry.id,
        executed_by: sessionUser.id,
        executed_at: new Date().toISOString(),
      };

      const updated = await updateSecurityAction({
        id: action.id,
        status: "success",
        approvedBy: sessionUser.id!,
        executedAt: new Date(),
        metadata: mergedMetadata,
      });
      if (!updated) {
        await deleteIpWhitelistEntry(whitelistEntry.id);
        return NextResponse.json({ message: "动作不存在" }, { status: 404 });
      }

      const receipt = await createSecurityActionReceipt({
        actionId: action.id,
        executor: "application",
        status: "success",
        detail: body.detail ?? "manual execute",
        raw: {
          actorUserId: sessionUser.id,
          actorRole: sessionUser.role,
        },
      });

      const clientDebugDetected = mergedMetadata["client_debug_detected"] === true;
      await safeEmitSecurityEventFromRequest(guardedRequest, {
        source: "admin",
        eventType: "security.action.executed",
        severity: clientDebugDetected ? "high" : "medium",
        userId: sessionUser.id!,
        metadata: {
          actionId: action.id,
          actionType: action.actionType,
          targetType: action.targetType,
          targetValue: action.targetValue,
          clientDebugDetected,
        },
      });

      return NextResponse.json({ action: updated, receipt });
    },
  );
}
