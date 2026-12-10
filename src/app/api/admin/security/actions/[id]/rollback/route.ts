import { NextResponse } from "next/server";
import { z } from "zod";
import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { withApiGuard } from "@/lib/security/api-guard";
import { readApplicationJson } from "@/lib/security/application-json";
import { safeEmitSecurityEventFromRequest } from "@/lib/security/security-event";
import { applySecurityAction, SecurityActionExecutionError } from "@/server/repositories/security-repository";

const bodySchema = z.object({ detail: z.string().trim().max(2000).optional() });

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withApiGuard(request, {
    scope: "api:admin:security:actions:rollback", auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    rateLimit: { namespace: "api:admin:security:actions:rollback", limit: 10, windowMs: 60_000, message: "安全动作操作过于频繁，请稍后再试。" },
    permission(sessionUser) { if (!canManageSecurityCenter(sessionUser)) throw new Error("Forbidden."); },
    onError(error) {
      if (error instanceof SecurityActionExecutionError) return NextResponse.json({ message: error.message }, { status: error.status });
      if (error instanceof z.ZodError || error instanceof SyntaxError) return NextResponse.json({ message: "请求参数不合法" }, { status: 400 });
      return NextResponse.json({ message: "安全动作操作失败，未确认成功，请刷新核对状态。" }, { status: 500 });
    },
  }, async ({ request: guardedRequest, sessionUser }) => {
    const id = z.string().uuid().parse((await context.params).id);
    const raw = await readApplicationJson(guardedRequest, "安全操作");
    if (raw instanceof Response) return raw;
    const body = bodySchema.parse(raw);
    const result = await applySecurityAction({ id, operation: "rollback", actor: sessionUser, detail: body.detail });
    await safeEmitSecurityEventFromRequest(guardedRequest, {
      source: "admin", eventType: "security.action.rollback", severity: "medium", userId: sessionUser.id!,
      metadata: { actionId: result.action.id, actionType: result.action.actionType, targetType: result.action.targetType, targetValue: result.action.targetValue },
    });
    return NextResponse.json(result);
  });
}
