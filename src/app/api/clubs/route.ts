import { NextResponse } from "next/server";

import { getMissingRelationSetupMessage } from "@/lib/db/errors";
import { listActiveClubs } from "@/server/repositories/club-repository";

export async function GET() {
  try {
    const clubList = await listActiveClubs();
    return NextResponse.json({
      data: clubList.map((club) => ({
        id: club.id,
        slug: club.slug,
        name: club.name,
        shortName: club.shortName,
        slogan: club.slogan,
        coverImage: club.coverImage,
        themeColor: club.themeColor,
        logoUrl: club.logoUrl,
        focusAreas: club.focusAreas,
        isActive: club.isActive,
      })),
    });
  } catch (error) {
    const setupMessage = getMissingRelationSetupMessage(error, "club", "社团");
    if (setupMessage) {
      return NextResponse.json({ data: [] });
    }
    console.error("[clubs:GET]", error);
    return NextResponse.json({ message: "获取社团列表失败。" }, { status: 500 });
  }
}
