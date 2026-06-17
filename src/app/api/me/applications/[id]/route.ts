import { NextResponse } from "next/server";

import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import {
  cancelApplicationByApplicant,
  getApplicationDetailForUser,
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

      const application = await cancelApplicationByApplicant({
        id,
        applicantUserId: sessionUser.id!,
      });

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
