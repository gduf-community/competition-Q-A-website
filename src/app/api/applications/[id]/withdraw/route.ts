import { NextResponse } from "next/server";
import { z } from "zod";

import { getSessionUser } from "@/lib/auth/session";
import { reportEvent } from "@/lib/server/observability";
import { createCsrfErrorResponse } from "@/lib/security/api-guard";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { getApplicationById, withdrawApplicationByApplicant } from "@/server/repositories/application-repository";

const withdrawSchema = z.object({
  comment: z.string().max(300).optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, ctx: RouteContext) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "请先登录。" }, { status: 401 });
    }

    const { id } = await ctx.params;
    const body = withdrawSchema.parse(
      await request.json().catch(() => ({})),
    );

    const existing = await getApplicationById(id);
    if (!existing) {
      return NextResponse.json({ message: "报名记录不存在。" }, { status: 404 });
    }

    const application = await withdrawApplicationByApplicant({
      id,
      applicantUserId: sessionUser.id,
      comment: body.comment
        ? sanitizePlainText(body.comment, { maxLength: 300 })
        : undefined,
    });

    await reportEvent({
      userId: sessionUser.id,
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
  } catch (error) {
    const csrfResponse = createCsrfErrorResponse(error);
    if (csrfResponse) {
      return csrfResponse;
    }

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
          : message.includes("不允许")
            ? 400
            : 500;
    return NextResponse.json({ message }, { status });
  }
}
