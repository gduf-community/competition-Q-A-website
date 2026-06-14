import { NextResponse } from "next/server";

import { isMissingRelationError } from "@/lib/db/errors";
import { withApiGuard } from "@/lib/security/api-guard";
import { submitExperiencePost } from "@/server/repositories/experience-post-repository";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:me:experience-posts:submit",
      auth: true,
      rateLimit: {
        namespace: "api:me:experience-posts:submit",
        limit: 10,
        windowMs: 60_000,
        message: "经验文章提交流程过于频繁，请稍后再试。",
      },
      onError(error) {
        if (isMissingRelationError(error)) {
          return NextResponse.json(
            { message: "经验文章功能尚未就绪，请联系管理员执行数据库迁移。" },
            { status: 503 },
          );
        }
        const message = error instanceof Error ? error.message : "提交失败。";
        const status = message.includes("文章不存在")
          ? 404
          : message.includes("草稿")
            ? 400
            : 500;
        return NextResponse.json({ message }, { status });
      },
    },
    async ({ sessionUser }) => {
      const { id } = await ctx.params;
      await submitExperiencePost(sessionUser.id!, id);
      return NextResponse.json({ success: true });
    },
  );
}
