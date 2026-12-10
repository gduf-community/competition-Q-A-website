export const dynamic = "force-dynamic";
import { withPublicReadTiming } from "@/lib/server/public-read-timing";
import { withApiGuard } from "@/lib/security/api-guard";
import { listAwardYearSummaries } from "@/server/repositories/award-gallery-repository";

export async function GET(request: Request) {
  return withPublicReadTiming(request, "award-years", (timedRequest, measure) => withApiGuard(timedRequest, { scope: "api:awards:years" }, async () =>
    Response.json(await measure("query", () => listAwardYearSummaries()), { headers: { "Cache-Control": "no-store" } }),
  ));
}
