import { NextResponse } from "next/server";

import { clubsData } from "@/lib/data/clubs";
import { isMissingRelationError } from "@/lib/db/errors";
import { getPublishedClubContentById } from "@/server/repositories/club-repository";

/**
 * 社团内容详情（公开，无需登录，仅返回 published 状态）。
 * GET /api/clubs/[slug]/contents/[id]
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string; id: string }> },
) {
  try {
    const { slug, id } = await params;

    const club = clubsData.find((c) => c.id === slug);
    if (!club) {
      return NextResponse.json({ message: "内容不存在。" }, { status: 404 });
    }

    const content = await getPublishedClubContentById(id);
    // 未发布或不属于该社团的内容一律返回 404，不泄露内容是否存在
    if (!content || content.clubSlug !== slug) {
      return NextResponse.json({ message: "内容不存在。" }, { status: 404 });
    }

    return NextResponse.json({ data: content });
  } catch (error) {
    if (isMissingRelationError(error)) {
      return NextResponse.json({ message: "内容不存在。" }, { status: 404 });
    }
    console.error("[clubs/[slug]/contents/[id]:GET]", error);
    return NextResponse.json({ message: "获取内容详情失败。" }, { status: 500 });
  }
}
