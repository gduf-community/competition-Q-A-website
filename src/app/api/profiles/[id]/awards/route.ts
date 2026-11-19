export const dynamic = "force-dynamic";

import { withApiGuard } from "@/lib/security/api-guard";
import { parseAwardLevelFilters } from "@/lib/contracts/award-gallery";
import { InvalidAwardPageError } from "@/server/repositories/award-gallery-cursor";
import { finalizeAwardUserPage, listAwardsByUser } from "@/server/repositories/award-gallery-repository";
import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_KEYS = new Set(["page", "limit", "levels", "excludeLevels"]);

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withApiGuard(request, { scope: "api:profiles:awards:public" }, async () => {
    const { id } = await params;
    if (!UUID.test(id)) return Response.json({ message: "用户不存在。" }, { status: 404 });
    const query = new URL(request.url).searchParams;
    if ([...query.keys()].some(key => !ALLOWED_KEYS.has(key))) {
      return Response.json({ code: "INVALID_INPUT", message: "请核对分页与等级筛选参数。" }, { status: 400 });
    }
    const levels = parseAwardLevelFilters(query.getAll("levels"));
    const excludeLevels = parseAwardLevelFilters(query.getAll("excludeLevels"));
    if (levels === null || excludeLevels === null || (levels.length && excludeLevels.length) ||
        query.getAll("page").length > 1 || query.getAll("limit").length > 1) {
      return Response.json({ code: "INVALID_INPUT", message: "请核对分页与等级筛选参数。" }, { status: 400 });
    }
    try {
      const data = await listAwardsByUser({
        userId: id,
        page: query.get("page") ?? undefined,
        limit: query.get("limit") ?? undefined,
        levels: levels.length ? levels : undefined,
        excludeLevels: excludeLevels.length ? excludeLevels : undefined,
      });
      if (!data) {
        return Response.json({ message: "该用户暂无公开获奖证书。" }, { status: 404 });
      }
      const resolved = await resolvePublicAssetUrls(data);
      const current = await finalizeAwardUserPage(resolved);
      if (!current) {
        return Response.json({ message: "该用户暂无公开获奖证书。" }, { status: 404 });
      }
      return Response.json(current, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (error instanceof InvalidAwardPageError) {
        return Response.json({ code: "INVALID_INPUT", message: error.message }, { status: 400 });
      }
      throw error;
    }
  });
}
