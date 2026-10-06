// Run policy, generation checks and audit on every request; cache only the public DTO loader.
export const dynamic = "force-dynamic";
import { getCachedPublicPortalResource } from "@/server/services/public-portal-service";
import { withApiGuard } from "@/lib/security/api-guard";
import { listApprovedAwardsForGallery } from "@/server/repositories/award-showcase-repository";
export async function GET(request: Request) {
  return withApiGuard(request, { scope: "api:awards:public" }, async () =>
    Response.json({ awards: await getCachedPublicPortalResource("awards", {}, listApprovedAwardsForGallery) }),
  );
}
