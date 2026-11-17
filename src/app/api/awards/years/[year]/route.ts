export const dynamic = "force-dynamic";
import { withApiGuard } from "@/lib/security/api-guard";
import { parseAwardYear } from "@/lib/contracts/award-gallery";
import { listAwardCompetitionsByYear } from "@/server/repositories/award-gallery-repository";

export async function GET(request: Request, { params }: { params: Promise<{ year: string }> }) {
  return withApiGuard(request, { scope: "api:awards:year" }, async () => {
    const year = parseAwardYear((await params).year);
    const data = year === null ? null : await listAwardCompetitionsByYear(year);
    return data ? Response.json(data, { headers: { "Cache-Control": "no-store" } }) : Response.json({ message: "该年度暂无公开获奖记录。" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  });
}
