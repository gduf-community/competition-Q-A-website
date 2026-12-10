export const dynamic = "force-dynamic";
import { withPublicReadTiming } from "@/lib/server/public-read-timing";
import { withApiGuard } from "@/lib/security/api-guard";
import { parseAwardYear } from "@/lib/contracts/award-gallery";
import { listAwardCompetitionsByYear } from "@/server/repositories/award-gallery-repository";

export async function GET(request: Request, { params }: { params: Promise<{ year: string }> }) {
  return withPublicReadTiming(request, "award-year", (timedRequest, measure) => withApiGuard(timedRequest, { scope: "api:awards:year" }, async () => {
    const year = parseAwardYear((await params).year);
    const data = year === null ? null : await measure("query", () => listAwardCompetitionsByYear(year));
    return data ? Response.json(data, { headers: { "Cache-Control": "no-store" } }) : Response.json({ message: "该年度暂无公开获奖记录。" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }));
}
