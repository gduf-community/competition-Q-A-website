import { cancelApplicationService } from "@/server/services/application-service";
import { NextResponse } from "next/server";

import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import {
  getApplicationDetailForUser,
  getApplicationForEdit,
  listRegistrationAuditLogsByApplicationIds,
} from "@/server/repositories/application-repository";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function DELETE(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:me:applications:cancel",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:me:applications:cancel",
        limit: 10,
        windowMs: 60_000,
        message: "取消报名操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const message = error instanceof Error ? error.message : "删除报名失败。";
        const status =
          message.includes("不存在")
            ? 404
            : message.includes("无权")
              ? 403
              : message.includes("不允许")
                ? 400
                : 500;
        return NextResponse.json({ message }, { status });
      },
    },
    async ({ sessionUser }) => {
      const { id } = await ctx.params;
      const existing = await getApplicationDetailForUser({
        applicationId: id,
        userId: sessionUser.id!,
        email: sessionUser.email,
      });

      if (!existing || existing.accessRole !== "owner") {
        return NextResponse.json(
          { message: "报名记录不存在。" },
          { status: 404 },
        );
      }

      const application = await cancelApplicationService(id, sessionUser);

      await reportEvent({
        userId: sessionUser.id!,
        eventType: "cancel_registration",
        targetType: "competition",
        targetId: existing.competitionId,
        sourcePage: "/api/me/applications/[id]",
        metadata: {
          applicationId: id,
          fromStatus: existing.status,
          toStatus: application.status,
        },
      });

      return NextResponse.json({ application });
    },
  );
}

export async function GET(request: Request, ctx: RouteContext) {
  return withApiGuard(request, { scope: "api:me:applications:detail", auth: true, requireCurrentAuthorization: true }, async ({ sessionUser }) => {
    const { id } = await ctx.params;
    const application = await getApplicationDetailForUser({ applicationId: id, userId: sessionUser.id!, email: sessionUser.email });
    if (!application) return NextResponse.json({ message: "报名记录不存在。" }, { status: 404 });
    const [logs, editData] = await Promise.all([listRegistrationAuditLogsByApplicationIds([id]),
      application.accessRole === "owner" ? getApplicationForEdit(id, sessionUser.id!) : undefined]);
    return NextResponse.json({ application, logs, editData: editData ?? null });
  });
}
