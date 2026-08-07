import { NextResponse } from "next/server";

import { clubsData } from "@/lib/data/clubs";

/**
 * 社团列表继续由静态配置提供，不走数据库。
 * GET /api/clubs
 */
export async function GET() {
  return NextResponse.json({
    data: clubsData.map((club) => ({
      slug: club.id,
      name: club.name,
      shortName: club.shortName,
      slogan: club.slogan,
      coverImage: club.coverImage,
      themeColor: club.themeColor,
      focusAreas: club.focusAreas,
    })),
  });
}
