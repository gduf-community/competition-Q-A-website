import { parseSearchQuery, searchParameter, SearchQueryError } from "@/lib/search";
// Run policy, generation checks and audit on every request; cache only the public DTO loader.
export const dynamic = "force-dynamic";
import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { getCachedPublicPortalResource } from "@/server/services/public-portal-service";
import { withApiGuard } from "@/lib/security/api-guard";
import { parseHallOfFameLevelSegment } from "@/lib/constants/hall-of-fame";
import { hallOfFamePublicViewQuerySchema } from "@/lib/contracts/hall-of-fame";
import { searchPublicHallOfFame, getHallOfFameEntries, getHallOfFameLevel, getHallOfFameNames } from "@/server/repositories/profile-repository";
export async function GET(request: Request) {
  return withApiGuard(request, {
    scope: "api:hall-of-fame:public",
    redactErrorDetails: true,
    onError(error) {
      if (error instanceof SearchQueryError) return Response.json({ code: error.code, message: error.message }, { status: 400 });
      return Response.json({ code: "UNAVAILABLE", message: "名人堂暂不可用。" }, { status: 503 });
    },
  }, async ({ request: guarded }) => {
    const params = new URL(guarded.url).searchParams;
    if (params.has("search")) {
      if (searchParameter(params, "search") !== "1" || [...params.keys()].some(key => !["search", "q", "mode", "page", "pageSize"].includes(key))) {
        throw new SearchQueryError("INVALID_QUERY", "无效的名人堂搜索条件。");
      }
      return Response.json(await searchPublicHallOfFame(parseSearchQuery(params)));
    }
    const parsed = hallOfFamePublicViewQuerySchema.safeParse(Object.fromEntries(params));
    if (!parsed.success || [...params.keys()].some(key => params.getAll(key).length !== 1)) {
      return Response.json({ code: "INVALID_INPUT", message: "请核对名单视图与等级。" }, { status: 400 });
    }
    const { view } = parsed.data;
    if (!view) {
      const entries = await getCachedPublicPortalResource("hall-of-fame", {}, getHallOfFameEntries);
      return Response.json(await resolvePublicAssetUrls({ entries }));
    }
    if (process.env.HALL_OF_FAME_LEVELS_ENABLED !== "1") {
      return Response.json({ code: "UNAVAILABLE", message: "分级名单尚未启用。" }, { status: 503 });
    }
    if (view === "names") {
      return Response.json(await getCachedPublicPortalResource("hall-of-fame-names", {}, getHallOfFameNames));
    }
    const level = parseHallOfFameLevelSegment(parsed.data.level!)!;
    const detail = await getCachedPublicPortalResource("hall-of-fame-level", { level },
      async () => resolvePublicAssetUrls(await getHallOfFameLevel(level)));
    return Response.json(detail);
  });
}
