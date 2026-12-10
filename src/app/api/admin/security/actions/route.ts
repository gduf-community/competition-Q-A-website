import { NextResponse } from "next/server";
import { z } from "zod";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { withApiGuard } from "@/lib/security/api-guard";
import { readApplicationJson } from "@/lib/security/application-json";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { safeEmitSecurityEventFromRequest } from "@/lib/security/security-event";
import {
  isCompatibleSecurityActionTarget,
  isValidSecurityTargetValue,
  securityActionTypes,
  securityTargetTypes,
} from "@/lib/security/security-action-policy";
import {
  createSecurityAction,
  getSecurityAlertById,
  getSecurityEventById,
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
  actionType: z.enum(securityActionTypes),
  targetType: z.enum(securityTargetTypes),
  targetValue: z.string().trim().min(1).max(255),
  ttlSeconds: z.coerce.number().int().min(0).max(86400).optional().nullable(),
  reason: z.string().trim().min(1).max(2000),
}).refine(
  (value) => isCompatibleSecurityActionTarget(value.actionType, value.targetType),
  { message: "动作类型与目标类型不兼容", path: ["targetType"] },
).superRefine((value, ctx) => {
  if (value.actionType === "allow_ip" && (!value.ttlSeconds || value.ttlSeconds < 1)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["ttlSeconds"], message: "放行动作必须设置 1–86400 秒有效期。" });
  }
  const validTarget = isValidSecurityTargetValue(
    value.targetType,
    value.targetValue,
  );
  if (!validTarget) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["targetValue"],
      message:
        value.targetType === "ip"
          ? "IP/CIDR 格式不合法"
          : "用户 ID 格式不合法",
    });
  }
});

class InvalidSourceAlertReferenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidSourceAlertReferenceError";
  }
}

async function resolveSourceAlertId(sourceAlertId: string | null | undefined) {
  if (!sourceAlertId) {
    return {
      sourceAlertId: null as string | null,
      resolvedFromEventId: null as string | null,
    };
  }

  const alert = await getSecurityAlertById(sourceAlertId);
  if (alert) {
    return {
      sourceAlertId: alert.id,
      resolvedFromEventId: null as string | null,
    };
  }

  const event = await getSecurityEventById(sourceAlertId);
  if (event?.alertId) {
    return {
      sourceAlertId: event.alertId,
      resolvedFromEventId: event.id,
    };
  }

  throw new InvalidSourceAlertReferenceError(
    "关联告警不存在。请填写告警中心中的告警编号；如果填写的是事件编号，则该事件必须已关联告警。",
  );
}

export async function GET(request: Request) {
  const sessionUser = await getSessionUser();
  if (!canManageSecurityCenter(sessionUser)) {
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
    return jsonWithPrivateNoStore(payload);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ message: "查询参数不合法" }, { status: 400 });
    }
    console.error("[admin/security/actions] failed:", error);
    return NextResponse.json({ message: "读取动作列表失败" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:security:actions:create",
      auth: true,
      requireCurrentAuthorization: true,
      redactErrorDetails: true,
      rateLimit: {
        namespace: "api:admin:security:actions:create",
        limit: 10,
        windowMs: 60_000,
        message: "创建安全动作过于频繁，请稍后再试。",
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
        if (error instanceof InvalidSourceAlertReferenceError) {
          return NextResponse.json({ message: error.message }, { status: 400 });
        }
        if (error instanceof SyntaxError) return NextResponse.json({ message: "请求参数不合法" }, { status: 400 });
        return NextResponse.json({ message: "创建动作失败" }, { status: 500 });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const raw = await readApplicationJson(guardedRequest, "安全操作");
      if (raw instanceof Response) return raw;
      const body = createSchema.parse(raw);
      const resolvedSource = await resolveSourceAlertId(body.sourceAlertId ?? null);
      const action = await createSecurityAction({
        sourceAlertId: resolvedSource.sourceAlertId,
        actionType: body.actionType,
        targetType: body.targetType,
        targetValue: body.targetValue,
        ttlSeconds: body.ttlSeconds ?? null,
        reason: body.reason,
        createdBy: sessionUser.id!,
        metadata: {
          source_event_id: resolvedSource.resolvedFromEventId,
          source_reference_id: body.sourceAlertId ?? null,
        },
      });

      await safeEmitSecurityEventFromRequest(guardedRequest, {
        source: "admin",
        eventType: "security.action.confirmation_required",
        severity: "medium",
        userId: sessionUser.id!,
        metadata: {
          actionId: action.id,
          actionType: action.actionType,
          targetType: action.targetType,
          targetValue: action.targetValue,
          actorRole: sessionUser.role,
          sourceEventId: resolvedSource.resolvedFromEventId,
        },
      });

      return NextResponse.json({ action }, { status: 201 });
    },
  );
}
