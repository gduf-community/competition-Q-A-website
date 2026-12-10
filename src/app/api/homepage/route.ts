import { withPublicReadTiming } from "@/lib/server/public-read-timing";
// Run policy, generation checks and audit on every request; cache only the public DTO loader.
export const dynamic = "force-dynamic";
import { after } from "next/server";
import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { getCachedPublicPortalResource } from "@/server/services/public-portal-service";
import { withApiGuard } from "@/lib/security/api-guard";
import { listPublicCompetitionSummaries } from "@/server/repositories/competition-repository";
import { listVisibleAwards } from "@/server/repositories/award-showcase-repository";
import { getHallOfFameEntries } from "@/server/repositories/profile-repository";
import { reportEvent } from "@/lib/server/observability";
export async function GET(request: Request) {
  return withPublicReadTiming(request, "homepage", (timedRequest, measure) => withApiGuard(timedRequest, {scope: "api:homepage:read"}, async ({sessionUser}) => {
    const [featuredCompetitions, awardShowcaseEntries, hallOfFameEntries] = await measure("data", () => getCachedPublicPortalResource("homepage", {}, () => Promise.all([
      listPublicCompetitionSummaries({sort: "featured", limit: 6}), listVisibleAwards(20), getHallOfFameEntries(),
    ])));
    // Snapshot identity, fields and occurrence time now; after() only performs the write.
    const event = {userId: sessionUser.id, eventType: "view_home", targetType: "portal", sourcePage: "/api/homepage", metadata: {featuredCompetitionCount: featuredCompetitions.length}, createdAt: new Date()};
    after(() => reportEvent(event));
    return Response.json(await measure("assets", () => resolvePublicAssetUrls({featuredCompetitions, awardShowcaseEntries, hallOfFameEntries})));
  }));
}
