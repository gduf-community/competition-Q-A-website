import { withPublicReadTiming } from "@/lib/server/public-read-timing";
import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { withApiGuard } from "@/lib/security/api-guard";
import { getVisibleAwardById } from "@/server/repositories/award-showcase-repository";
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withPublicReadTiming(request, "award", (timedRequest, measure) => withApiGuard(timedRequest, { scope: "api:awards:detail" }, async () => {
    const { id } = await params; const award = await measure("query", () => getVisibleAwardById(id));
    return award ? Response.json(await measure("assets", () => resolvePublicAssetUrls({ award }))) : Response.json({ message: "成果不存在。" }, { status: 404 });
  }));
}
