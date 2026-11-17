export const dynamic = "force-dynamic";
import { withApiGuard } from "@/lib/security/api-guard";
import { listAwardYearSummaries } from "@/server/repositories/award-gallery-repository";

export async function GET(request: Request) {
  return withApiGuard(request, { scope: "api:awards:years" }, async () =>
    Response.json(await listAwardYearSummaries(), { headers: { "Cache-Control": "no-store" } }),
  );
}
