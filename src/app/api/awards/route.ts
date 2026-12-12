import { parseAwardYear, parseAwardCompetitionId, parseAwardLevelFilters } from "@/lib/contracts/award-gallery";
import { parseSearchQuery, searchParameter, SearchQueryError } from "@/lib/search";
import { SearchServiceError, isSearchTimeout } from "@/lib/server/search-sql";
import { searchPublicAwards } from "@/server/repositories/award-gallery-repository";
import { withPublicReadTiming } from "@/lib/server/public-read-timing";
// Read the current gallery in bulk; avoid two full publication fingerprints per request.
export const dynamic = "force-dynamic";
import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { withApiGuard } from "@/lib/security/api-guard";
import { getDatabasePoolMetrics } from "@/lib/db/pool-metrics";
import { filterCurrentlyApprovedAwards, listApprovedAwardsForGallery } from "@/server/repositories/award-showcase-repository";
export async function GET(request: Request) {
  const started = performance.now();
  let status = 500;
  try {
    const response = await withPublicReadTiming(request, "awards", (timedRequest, measure) => withApiGuard(timedRequest, { scope: "api:awards:public" }, async () => {
      const params = new URL(timedRequest.url).searchParams;
      if (params.has("search")) {
        try {
          const allowed = ["search", "q", "mode", "page", "pageSize", "year", "competitionId", "levels", "excludeLevels"];
          const query = parseSearchQuery(params);
          const year = params.has("year") ? parseAwardYear(searchParameter(params, "year")!) : undefined;
          const competitionId = params.has("competitionId") ? parseAwardCompetitionId(searchParameter(params, "competitionId")!) : undefined;
          const levels = parseAwardLevelFilters(params.getAll("levels"));
          const excludeLevels = parseAwardLevelFilters(params.getAll("excludeLevels"));
          if (searchParameter(params, "search") !== "1" || [...params.keys()].some(key => !allowed.includes(key)) ||
            year === null || competitionId === null || !levels || !excludeLevels || (levels.length && excludeLevels.length)) {
            throw new SearchQueryError("INVALID_QUERY", "无效的荣誉筛选条件。");
          }
          const filters = { year, competitionId, levels, excludeLevels };
          const result = await measure("query", () => searchPublicAwards(query, filters));
          return Response.json({ ...result, filters });
        } catch (error) {
          if (error instanceof SearchQueryError) return Response.json({ code: error.code, message: error.message }, { status: 400 });
          if (error instanceof SearchServiceError || isSearchTimeout(error)) {
            return Response.json({ code: error instanceof SearchServiceError ? error.code : "SEARCH_TIMEOUT", message: "请缩小搜索范围后重试。" }, { status: 503 });
          }
          throw error;
        }
      }
      const rows = await measure("query", () => listApprovedAwardsForGallery());
      const { awards } = await measure("assets", () => resolvePublicAssetUrls({ awards: rows }));
      // This final current-state read also removes metadata when assets have already been revoked.
      return Response.json({ awards: await measure("eligibility", () => filterCurrentlyApprovedAwards(awards)) });
    }));
    status = response.status;
    return response;
  } finally {
    console.info("[api:awards:public:timing]", JSON.stringify({
      durationMs: performance.now() - started, status, pool: getDatabasePoolMetrics(),
    }));
  }
}
