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
