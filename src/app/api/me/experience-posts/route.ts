import { NextResponse } from "next/server";

import { isMissingRelationError } from "@/lib/db/errors";
import { getSessionUser } from "@/lib/auth/session";
import { withApiGuard } from "@/lib/security/api-guard";
import { listMyExperiencePosts } from "@/server/repositories/experience-post-repository";

export async function GET() {
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "请先登录。" }, { status: 401 });
    }
    const posts = await listMyExperiencePosts(sessionUser.id);
    return NextResponse.json({ data: posts });
  } catch (error) {
    if (isMissingRelationError(error)) {
      return NextResponse.json({ message: "经验文章功能尚未就绪。" }, { status: 503 });
    }
    console.error("[me/experience-posts:GET]", error);
    return NextResponse.json(
      { message: "获取文章列表失败。" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:me:experience-posts:create",
      auth: true,
      rateLimit: {
        namespace: "api:me:experience-posts:create",
        limit: 10,
        windowMs: 60_000,
        message: "经验文章写操作过于频繁，请稍后再试。",
      },
      onError(error) {
        if (isMissingRelationError(error)) {
          return NextResponse.json(
            { message: "经验文章功能尚未就绪，请联系管理员执行数据库迁移。" },
            { status: 503 },
          );
        }
        const message = error instanceof Error ? error.message : "创建文章失败。";
        return NextResponse.json({ message }, { status: 500 });
      },
    },
    async () =>
      NextResponse.json(
        {
          message:
            "经验文章只能由超级管理员发起邀请并生成待写草稿，个人不能自行新建。",
        },
        { status: 403 },
      ),
  );
}
