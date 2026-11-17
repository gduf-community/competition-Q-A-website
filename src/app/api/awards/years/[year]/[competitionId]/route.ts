export const dynamic = "force-dynamic";
import { withApiGuard } from "@/lib/security/api-guard";
import { parseAwardYear, parseAwardCompetitionId, parseAwardLevelFilters } from "@/lib/contracts/award-gallery";
import { listAwardsByCompetition, finalizeAwardCompetitionPage } from "@/server/repositories/award-gallery-repository";
import { InvalidAwardPageError, parseAwardPage } from "@/server/repositories/award-gallery-cursor";
import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";

export async function GET(request: Request, { params }: { params: Promise<{ year: string; competitionId: string }> }) {
  return withApiGuard(request, { scope: "api:awards:competition" }, async () => {
    const input = await params;
    const year = parseAwardYear(input.year);
    const competitionId = parseAwardCompetitionId(input.competitionId);
    const missing = () => Response.json({ message: "该年度赛事暂无公开获奖记录。" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    if (year === null || competitionId === null) return missing();
    const query = new URL(request.url).searchParams;
    const levels = parseAwardLevelFilters(query.getAll("levels"));
    const excludeLevels = parseAwardLevelFilters(query.getAll("excludeLevels"));
    const selection = { year, competitionId, limit: query.get("limit") ?? undefined, cursor: query.get("cursor") ?? undefined,
      page: query.get("page") ?? undefined, levels: levels?.length ? levels : undefined,
      excludeLevels: excludeLevels?.length ? excludeLevels : undefined };
    try {
      if (levels === null || excludeLevels === null || (selection.levels && selection.excludeLevels) ||
        [...query.keys()].some(key => !["limit", "cursor", "page", "levels", "excludeLevels"].includes(key)) ||
        query.getAll("limit").length > 1 || query.getAll("cursor").length > 1 || query.getAll("page").length > 1) throw new InvalidAwardPageError();
      parseAwardPage(selection);
    } catch (error) {
      if (error instanceof InvalidAwardPageError) return Response.json({ message: error.message, code: "INVALID_AWARD_PAGE" }, { status: 400 });
      throw error;
    }
    const start = performance.now();
    const data = await listAwardsByCompetition(selection);
    const queried = performance.now();
    if (!data) return missing();
    // A numbered page beyond the last page is missing, not an empty success.
    if (data.page.pageCount !== null && data.page.pageNumber !== null && data.page.pageNumber > data.page.pageCount) return missing();
    const resolved = await resolvePublicAssetUrls(data);
    const assets = performance.now();
    const current = await finalizeAwardCompetitionPage(resolved, { levels: selection.levels, excludeLevels: selection.excludeLevels });
    return current ? Response.json(current, { headers: { "Cache-Control": "no-store", "Server-Timing": `query;dur=${(queried-start).toFixed(1)}, assets;dur=${(assets-queried).toFixed(1)}, eligibility;dur=${(performance.now()-assets).toFixed(1)}` } }) : missing();
  });
}
