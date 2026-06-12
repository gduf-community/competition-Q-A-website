import { NextResponse } from "next/server";

import { getSessionUser } from "@/lib/auth/session";
import { isMissingRelationError } from "@/lib/db/errors";
import { createCsrfErrorResponse } from "@/lib/security/api-guard";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { submitExperiencePost } from "@/server/repositories/experience-post-repository";
import { assertShowcaseInvitationForUser } from "@/server/repositories/hall-of-fame-repository";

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

    await assertShowcaseInvitationForUser(sessionUser.id);

    const { id } = await ctx.params;
    await submitExperiencePost(sessionUser.id, id);
    return NextResponse.json({ success: true });
  } catch (error) {
    const csrfResponse = createCsrfErrorResponse(error);
    if (csrfResponse) {
      return csrfResponse;
    }
    if (isMissingRelationError(error)) {
      return NextResponse.json(
        { message: "经验文章功能尚未就绪，请联系管理员执行数据库迁移。" },
        { status: 503 },
      );
    }
    const message = error instanceof Error ? error.message : "提交失败。";
    const status = message.includes("文章不存在")
      ? 404
      : message.includes("仅受超级管理员邀请")
        ? 403
        : message.includes("草稿")
          ? 400
          : 500;
    console.error("[me/experience-posts/[id]/submit]", error);
    return NextResponse.json({ message }, { status });
  }
}
