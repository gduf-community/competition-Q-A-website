import { NextResponse } from "next/server";

import { getSessionUser } from "@/lib/auth/session";
import { isMissingRelationError } from "@/lib/db/errors";
import { createCsrfErrorResponse } from "@/lib/security/api-guard";
import { assertSameOrigin } from "@/lib/security/origin-guard";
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
      return NextResponse.json({ data: [] });
    }
    console.error("[me/experience-posts:GET]", error);
    return NextResponse.json(
      { message: "获取文章列表失败。" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "请先登录。" }, { status: 401 });
    }

    return NextResponse.json(
      {
        message:
          "经验文章只能由超级管理员发起邀请并生成待写草稿，个人不能自行新建。",
      },
      { status: 403 },
    );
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
    const message = error instanceof Error ? error.message : "创建文章失败。";
    console.error("[me/experience-posts:POST]", error);
    return NextResponse.json({ message }, { status: 500 });
  }
}
