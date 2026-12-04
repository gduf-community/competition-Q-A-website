import { NextResponse } from "next/server";
import { z } from "zod";

import { hasRole, isSuperAdminRole } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { isMissingRelationError } from "@/lib/db/errors";
import type { ExperiencePostStatus } from "@/lib/contracts/profiles";
import { getExperiencePostForReview, listForReview } from "@/server/repositories/experience-post-repository";

export async function GET(request: Request) {
  try {
    const sessionUser = await getSessionUser();
    if (
      !sessionUser.id ||
      (!isSuperAdminRole(sessionUser) && !hasRole(sessionUser, "supervisor"))
    ) {
      return NextResponse.json({ message: "无权访问。" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (id !== null) {
      if (!z.uuid().safeParse(id).success) return NextResponse.json({ message: "文章编号不合法。" }, { status: 400 });
      const post = await getExperiencePostForReview(id);
      return post ? NextResponse.json({ data: post }) : NextResponse.json({ message: "文章不存在。" }, { status: 404 });
    }
    const statusParam = searchParams.get("status") as ExperiencePostStatus | null;
    const validStatuses: ExperiencePostStatus[] = [
      "draft",
      "pending_review",
      "published",
      "offline",
    ];
    const statusFilter =
      statusParam && validStatuses.includes(statusParam)
        ? statusParam
        : undefined;

    const posts = await listForReview(statusFilter);
    return NextResponse.json({
      data: posts,
      permissions: {
        canManage: isSuperAdminRole(sessionUser),
      },
    });
  } catch (error) {
    if (isMissingRelationError(error)) {
      return NextResponse.json({ data: [] });
    }
    console.error("[admin/experience-posts:GET]", error);
    return NextResponse.json(
      { message: "获取文章列表失败。" },
      { status: 500 },
    );
  }
}
