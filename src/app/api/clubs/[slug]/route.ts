import { NextResponse } from "next/server";

import { isMissingRelationError } from "@/lib/db/errors";
import {
  getClubBySlug,
  getClubContacts,
} from "@/server/repositories/club-repository";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  try {
    const { slug } = await params;
    const club = await getClubBySlug(slug);
    if (!club || !club.isActive) {
      return NextResponse.json({ message: "社团不存在。" }, { status: 404 });
    }

    const contacts = await getClubContacts(club.id);

    return NextResponse.json({
      data: {
        id: club.id,
        slug: club.slug,
        name: club.name,
        shortName: club.shortName,
        slogan: club.slogan,
        description: club.description,
        coverImage: club.coverImage,
        themeColor: club.themeColor,
        logoUrl: club.logoUrl,
        focusAreas: club.focusAreas,
        joinGuide: club.joinGuide,
        contacts: contacts.map((contact) => ({
          contactType: contact.contactType,
          label: contact.label,
          value: contact.value,
        })),
      },
    });
  } catch (error) {
    if (isMissingRelationError(error)) {
      return NextResponse.json({ message: "社团不存在。" }, { status: 404 });
    }
    console.error("[clubs/[slug]:GET]", error);
    return NextResponse.json({ message: "获取社团详情失败。" }, { status: 500 });
  }
}
