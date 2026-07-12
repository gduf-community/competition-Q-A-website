import { NextResponse } from "next/server";

import { isMissingRelationError } from "@/lib/db/errors";
import {
  getClubBySlug,
  getPublishedClubContentById,
} from "@/server/repositories/club-repository";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string; id: string }> },
) {
  try {
    const { slug, id } = await params;
    const club = await getClubBySlug(slug);
    if (!club || !club.isActive) {
      return NextResponse.json({ message: "社团不存在。" }, { status: 404 });
    }

    const content = await getPublishedClubContentById(id);
    if (!content || content.clubId !== club.id) {
      // 未发布或不属于该社团的内容一律返回 404，不泄露内容是否存在。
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
