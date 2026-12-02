// Run policy, generation checks and audit on every request; cache only the public DTO loader.
export const dynamic = "force-dynamic";
import { getCachedPublicPortalResource } from "@/server/services/public-portal-service";
import { jsonWithPrivateNoStore, withPrivateNoStoreHeaders } from "@/lib/security/response-headers";

import { clubsData } from "@/lib/data/clubs";
import { isMissingRelationError } from "@/lib/db/errors";
import { getClubContacts } from "@/server/repositories/club-repository";
import { ClubValidationError } from "@/server/errors/club-errors";
import { clubApiErrorResponse } from "@/app/api/club-error-response";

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
      return jsonWithPrivateNoStore({ message: "社团不存在。" }, { status: 404 });
    }

    const contacts = await getCachedPublicPortalResource("clubs", {slug}, () => getClubContacts(slug));

    return jsonWithPrivateNoStore({
      data: {
        slug: club.id,
        name: club.name,
        shortName: club.shortName,
        slogan: club.slogan,
        description: club.description,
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
    if (error instanceof ClubValidationError) {
      const response = clubApiErrorResponse(error, "获取社团详情失败。");
      return new Response(response.body, withPrivateNoStoreHeaders({ status: response.status, headers: response.headers }));
    }
    if (isMissingRelationError(error)) return jsonWithPrivateNoStore({message: "社团服务暂不可用。"}, {status: 503});
    console.error("[clubs/[slug]:GET]", error);
    return jsonWithPrivateNoStore({ message: "获取社团详情失败。" }, { status: 500 });
  }
}
