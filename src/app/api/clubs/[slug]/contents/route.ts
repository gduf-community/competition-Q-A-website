// Run policy, generation checks and audit on every request; cache only the public DTO loader.
export const dynamic = "force-dynamic";
import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { getCachedPublicPortalResource } from "@/server/services/public-portal-service";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { z } from "zod";

import { clubsData } from "@/lib/data/clubs";
import { isMissingRelationError } from "@/lib/db/errors";
import {
  countPublishedClubContents,
  countPublishedClubContentsByType,
  getClubContacts,
  listPublishedClubContents,
} from "@/server/repositories/club-repository";

const queryTypeSchema = z
  .enum(["recruitment", "activity", "announcement", "event_summary"])
  .optional();

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;

/**
 * 社团已发布内容列表（公开，无需登录）。
 * 列表不返回 content 富文本大字段，详情接口才返回。
 * GET /api/clubs/[slug]/contents?type=recruitment&limit=20&offset=0
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  try {
    const { slug } = await params;

    // 校验 slug 是否属于固定社团
    const club = clubsData.find((c) => c.id === slug);
    if (!club) {
      return jsonWithPrivateNoStore({ message: "社团不存在。" }, { status: 404 });
    }

    const { searchParams } = new URL(request.url);
    const parsedType = queryTypeSchema.safeParse(
      searchParams.get("type") ?? undefined,
    );
    if (!parsedType.success) {
      return jsonWithPrivateNoStore(
        { message: "无效的内容类型参数。" },
        { status: 400 },
      );
    }
    const typeFilter = parsedType.data;
    const overview = searchParams.get("overview");
    if (searchParams.getAll("overview").length > 1 || (overview !== null && overview !== "1")) {
      return jsonWithPrivateNoStore({ message: "无效的社团概览参数。" }, { status: 400 });
    }

    const rawLimit = Number(searchParams.get("limit") ?? DEFAULT_LIMIT);
    const rawOffset = Number(searchParams.get("offset") ?? 0);
    const limit =
      Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(Math.floor(rawLimit), MAX_LIMIT)
        : DEFAULT_LIMIT;
    const offset =
      Number.isFinite(rawOffset) && rawOffset >= 0
        ? Math.floor(rawOffset)
        : 0;

    const [contents, total, overviewData] = await getCachedPublicPortalResource("clubs", {slug, type: typeFilter, limit, offset, overview}, () => Promise.all([
      listPublishedClubContents(slug, typeFilter, limit, offset),
      countPublishedClubContents(slug, typeFilter),
      overview === "1" ? Promise.all([countPublishedClubContentsByType(slug), getClubContacts(slug)]).then(([counts, contacts]) => ({
        counts,
        contacts: contacts.map(({ contactType, label, value }) => ({ contactType, label, value })),
      })) : null,
    ]));

    return jsonWithPrivateNoStore({
      data: await resolvePublicAssetUrls(contents),
      pagination: { total, limit, offset },
      ...(overviewData ?? {}),
    });
  } catch (error) {
    if (isMissingRelationError(error)) {
      return jsonWithPrivateNoStore({message: "社团服务暂不可用。"}, {status: 503});
    }
    console.error("[clubs/[slug]/contents:GET]", error);
    return jsonWithPrivateNoStore({ message: "获取社团内容失败。" }, { status: 500 });
  }
}
