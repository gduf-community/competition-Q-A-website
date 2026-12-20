import { withdrawApplicationService } from "@/server/services/application-service";
import { NextResponse } from "next/server";
import { z } from "zod";

import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { readApplicationJson } from "@/lib/security/application-json";
import {
  getApplicationDetailForUser,
} from "@/server/repositories/application-repository";

const withdrawSchema = z.object({
  comment: z.string().max(300).optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:applications:withdraw",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:applications:withdraw",
        limit: 10,
        windowMs: 60_000,
        message: "撤回报名操作过于频繁，请稍后再试。",
      },
      onError(error) {
        if (error instanceof z.ZodError) {
          const message = error.issues.map((issue) => issue.message).join("；");
          return NextResponse.json({ message }, { status: 400 });
        }

        const message = error instanceof Error ? error.message : "撤回报名失败。";
        const status =
          message.includes("不存在")
            ? 404
            : message.includes("无权")
              ? 403
              : message.includes("不允许") ||
                  message.includes("报名已截止") ||
                  message.includes("报名尚未开始")
                ? 400
                : 500;
        return NextResponse.json({ message }, { status });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await ctx.params;
      const input = await readApplicationJson(guardedRequest, "报名", "empty-object");
      if (input instanceof Response) return input;
      const body = withdrawSchema.parse(input);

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

      const application = await withdrawApplicationService(id, body.comment, sessionUser);

      await reportEvent({
        userId: sessionUser.id!,
        eventType: "withdraw_registration",
        targetType: "competition",
        targetId: existing.competitionId,
        sourcePage: "/api/applications/[id]/withdraw",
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
