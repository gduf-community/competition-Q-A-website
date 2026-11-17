// Run policy, generation checks and audit on every request; cache only the public DTO loader.
export const dynamic = "force-dynamic";
import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { getCachedPublicPortalResource } from "@/server/services/public-portal-service";
import type { ClubContentRow, PublicClubContent } from "@/lib/contracts/clubs";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";

import { clubsData } from "@/lib/data/clubs";
import { isMissingRelationError } from "@/lib/db/errors";
import { getPublishedClubContentById } from "@/server/repositories/club-repository";

/** Public reads exclude authors, review history and private object storage keys. */
function toPublicClubContent(content: ClubContentRow): PublicClubContent {
  return {
    id: content.id, clubSlug: content.clubSlug, contentType: content.contentType,
    title: content.title, content: content.content, coverImage: content.coverImage,
    coverImages: content.coverImages, status: content.status, revision: content.revision,
    recruitmentStartAt: content.recruitmentStartAt, recruitmentEndAt: content.recruitmentEndAt,
    registrationUrl: content.registrationUrl, eventStartAt: content.eventStartAt, eventEndAt: content.eventEndAt,
    eventLocation: content.eventLocation, publishedAt: content.publishedAt,
    createdAt: content.createdAt, updatedAt: content.updatedAt,
  };
}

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
      return jsonWithPrivateNoStore({ message: "内容不存在。" }, { status: 404 });
    }

    const data = await getCachedPublicPortalResource("clubs", {slug, id}, async () => {
      const content = await getPublishedClubContentById(id);
      // 未发布或不属于该社团的内容一律返回 404，不泄露内容是否存在
      if (!content || content.clubSlug !== slug) {
        return null;
      }
  
      return toPublicClubContent(content);
      });
    if (!data) return jsonWithPrivateNoStore({ message: "内容不存在。" }, { status: 404 });
    return jsonWithPrivateNoStore({data: await resolvePublicAssetUrls(data)});
  } catch (error) {
    if (isMissingRelationError(error)) {
      return jsonWithPrivateNoStore({ message: "社团服务暂不可用。" }, { status: 503 });
    }
    console.error("[clubs/[slug]/contents/[id]:GET]", error);
    return jsonWithPrivateNoStore({ message: "获取内容详情失败。" }, { status: 500 });
  }
}
