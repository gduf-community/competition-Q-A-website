// Run policy, generation checks and audit on every request; cache only the public DTO loader.
export const dynamic = "force-dynamic";
import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { getCachedPublicPortalResource } from "@/server/services/public-portal-service";
import { withApiGuard } from "@/lib/security/api-guard";
import { getHallOfFameEntries } from "@/server/repositories/profile-repository";
export async function GET(request: Request) {
  return withApiGuard(request, { scope: "api:hall-of-fame:public" }, async () => Response.json(await resolvePublicAssetUrls({ entries: await getCachedPublicPortalResource("hall-of-fame", {}, getHallOfFameEntries) })));
}
