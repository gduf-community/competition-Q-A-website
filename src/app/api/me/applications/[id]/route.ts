import { NextResponse } from "next/server";

import { getSessionUser } from "@/lib/auth/session";
import { reportEvent } from "@/lib/server/observability";
import { createCsrfErrorResponse } from "@/lib/security/api-guard";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import {
  getApplicationById,
  cancelApplicationByApplicant,
} from "@/server/repositories/application-repository";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function DELETE(_request: Request, ctx: RouteContext) {
  try {
    assertSameOrigin(_request);

    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "请先登录。" }, { status: 401 });
    }

    const { id } = await ctx.params;

    const existing = await getApplicationById(id);
    if (!existing) {
      return NextResponse.json({ message: "报名记录不存在。" }, { status: 404 });
    }

    const application = await cancelApplicationByApplicant({
      id,
      applicantUserId: sessionUser.id,
    });

    await reportEvent({
      userId: sessionUser.id,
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
  } catch (error) {
    const csrfResponse = createCsrfErrorResponse(error);
    if (csrfResponse) {
      return csrfResponse;
    }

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
  }
}
