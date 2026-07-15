import { NextResponse } from "next/server";

import { clubsData } from "@/lib/data/clubs";
import { isMissingRelationError } from "@/lib/db/errors";
import { getClubContacts } from "@/server/repositories/club-repository";

/**
 * 社团详情：基础信息来自静态配置，联系方式来自数据库（可维护部分）。
 * GET /api/clubs/[slug]
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  try {
    const { slug } = await params;
    const club = clubsData.find((c) => c.id === slug);
    if (!club) {
      return NextResponse.json({ message: "社团不存在。" }, { status: 404 });
    }

    let contacts: Awaited<ReturnType<typeof getClubContacts>> = [];
    try {
      contacts = await getClubContacts(slug);
    } catch (err) {
      if (!isMissingRelationError(err)) {
        console.error("[clubs/[slug]:GET] contacts error", err);
      }
    }

    return NextResponse.json({
      data: {
        slug: club.id,
        name: club.name,
        shortName: club.shortName,
        slogan: club.slogan,
        description: club.description,
        coverImage: club.coverImage,
        themeColor: club.themeColor,
        focusAreas: club.focusAreas,
        joinGuide: club.joinGuide,
        contacts: contacts.map((c) => ({
          contactType: c.contactType,
          label: c.label,
          value: c.value,
        })),
      },
    });
  } catch (error) {
    console.error("[clubs/[slug]:GET]", error);
    return NextResponse.json({ message: "获取社团详情失败。" }, { status: 500 });
  }
}
