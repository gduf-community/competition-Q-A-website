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
    if (action.status === "rolled_back") {
      return NextResponse.json({ message: "动作已回滚" }, { status: 409 });
    }

    const body = bodySchema.parse(await request.json());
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

    await safeEmitSecurityEventFromRequest(request, {
      source: "admin",
      eventType: "security.action.rollback",
      severity: "medium",
      userId: sessionUser.id,
      metadata: {
        actionId: action.id,
        actionType: action.actionType,
        targetType: action.targetType,
        targetValue: action.targetValue,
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
    console.error("[admin/security/actions/rollback] failed:", error);
    return NextResponse.json({ message: "回滚动作失败" }, { status: 500 });
  }
}
