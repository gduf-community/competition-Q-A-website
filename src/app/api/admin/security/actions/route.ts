import { NextResponse } from "next/server";
import { z } from "zod";

import { canAccessDashboard, canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { createCsrfErrorResponse } from "@/lib/security/api-guard";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { safeEmitSecurityEventFromRequest } from "@/lib/security/security-event";
import {
  createSecurityAction,
  listSecurityActions,
} from "@/server/repositories/security-repository";

const querySchema = z.object({
  actionType: z.string().trim().min(1).max(120).optional(),
  targetType: z.string().trim().min(1).max(64).optional(),
  targetValue: z.string().trim().min(1).max(255).optional(),
  status: z
    .enum(["pending", "executing", "success", "failed", "expired", "rolled_back"])
    .optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
});

const createSchema = z.object({
  sourceAlertId: z.string().uuid().optional().nullable(),
  actionType: z.string().trim().min(1).max(120),
  targetType: z.string().trim().min(1).max(64),
  targetValue: z.string().trim().min(1).max(255),
  ttlSeconds: z.coerce.number().int().min(0).max(86400).optional().nullable(),
  reason: z.string().trim().min(1).max(2000),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export async function GET(request: Request) {
  const sessionUser = await getSessionUser();
  if (!canAccessDashboard(sessionUser)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  try {
    const url = new URL(request.url);
    const parsed = querySchema.parse({
      actionType: url.searchParams.get("action_type")?.trim() || undefined,
      targetType: url.searchParams.get("target_type")?.trim() || undefined,
      targetValue: url.searchParams.get("target_value")?.trim() || undefined,
      status: url.searchParams.get("status")?.trim() || undefined,
      page: url.searchParams.get("page")?.trim() || undefined,
      pageSize: url.searchParams.get("page_size")?.trim() || undefined,
    });

    const payload = await listSecurityActions({
      actionType: parsed.actionType,
      targetType: parsed.targetType,
      targetValue: parsed.targetValue,
      status: parsed.status,
      page: parsed.page,
      pageSize: parsed.pageSize,
    });
    return NextResponse.json(payload);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ message: "查询参数不合法" }, { status: 400 });
    }
    console.error("[admin/security/actions] failed:", error);
    return NextResponse.json({ message: "读取动作列表失败" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!canManageSecurityCenter(sessionUser)) {
      return NextResponse.json({ message: "无权执行该操作" }, { status: 403 });
    }
    if (!sessionUser.id) {
      return NextResponse.json({ message: "登录状态失效" }, { status: 401 });
    }

    const body = createSchema.parse(await request.json());
    const action = await createSecurityAction({
      sourceAlertId: body.sourceAlertId ?? null,
      actionType: body.actionType,
      targetType: body.targetType,
      targetValue: body.targetValue,
      ttlSeconds: body.ttlSeconds ?? null,
      reason: body.reason,
      createdBy: sessionUser.id,
      metadata: body.metadata ?? {},
    });

    await safeEmitSecurityEventFromRequest(request, {
      source: "admin",
      eventType: "security.action.confirmation_required",
      severity: "medium",
      userId: sessionUser.id,
      metadata: {
        actionId: action.id,
        actionType: action.actionType,
        targetType: action.targetType,
        targetValue: action.targetValue,
        actorRole: sessionUser.role,
        clientDebugDetected: Boolean(
          body.metadata && (body.metadata.client_debug_detected as boolean | undefined),
        ),
      },
    });

    return NextResponse.json({ action }, { status: 201 });
  } catch (error) {
    const csrfResponse = createCsrfErrorResponse(error);
    if (csrfResponse) {
      return csrfResponse;
    }
    if (error instanceof z.ZodError) {
      const message = error.issues.map((item) => item.message).join("；");
      return NextResponse.json({ message }, { status: 400 });
    }
    console.error("[admin/security/actions:create] failed:", error);
    return NextResponse.json({ message: "创建动作失败" }, { status: 500 });
  }
}
