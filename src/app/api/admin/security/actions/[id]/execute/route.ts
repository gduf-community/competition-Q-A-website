import { NextResponse } from "next/server";
import { z } from "zod";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { createCsrfErrorResponse } from "@/lib/security/api-guard";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { safeEmitSecurityEventFromRequest } from "@/lib/security/security-event";
import {
  createSecurityActionReceipt,
  getSecurityActionById,
  updateSecurityAction,
} from "@/server/repositories/security-repository";

const bodySchema = z.object({
  detail: z.string().trim().max(2000).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!canManageSecurityCenter(sessionUser)) {
      return NextResponse.json({ message: "无权执行该操作" }, { status: 403 });
    }
    if (!sessionUser.id) {
      return NextResponse.json({ message: "登录状态失效" }, { status: 401 });
    }

    const { id } = await context.params;
    const action = await getSecurityActionById(id);
    if (!action) {
      return NextResponse.json({ message: "动作不存在" }, { status: 404 });
    }
    if (action.status === "success") {
      return NextResponse.json({ message: "动作已执行" }, { status: 409 });
    }
    if (action.status === "rolled_back") {
      return NextResponse.json({ message: "已回滚动作不可再次执行" }, { status: 409 });
    }

    const body = bodySchema.parse(await request.json());
    const mergedMetadata: Record<string, unknown> = {
      ...(action.metadata ?? {}),
      ...(body.metadata ?? {}),
      executed_by: sessionUser.id,
      executed_at: new Date().toISOString(),
    };

    const updated = await updateSecurityAction({
      id: action.id,
      status: "success",
      approvedBy: sessionUser.id,
      executedAt: new Date(),
      metadata: mergedMetadata,
    });
    if (!updated) {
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
    await safeEmitSecurityEventFromRequest(request, {
      source: "admin",
      eventType: "security.action.executed",
      severity: clientDebugDetected ? "high" : "medium",
      userId: sessionUser.id,
      metadata: {
        actionId: action.id,
        actionType: action.actionType,
        targetType: action.targetType,
        targetValue: action.targetValue,
        clientDebugDetected,
      },
    });

    return NextResponse.json({ action: updated, receipt });
  } catch (error) {
    const csrfResponse = createCsrfErrorResponse(error);
    if (csrfResponse) {
      return csrfResponse;
    }
    if (error instanceof z.ZodError) {
      const message = error.issues.map((item) => item.message).join("；");
      return NextResponse.json({ message }, { status: 400 });
    }
    console.error("[admin/security/actions/execute] failed:", error);
    return NextResponse.json({ message: "执行动作失败" }, { status: 500 });
  }
}
