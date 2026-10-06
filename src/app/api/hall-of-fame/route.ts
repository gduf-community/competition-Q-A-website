// Run policy, generation checks and audit on every request; cache only the public DTO loader.
export const dynamic = "force-dynamic";
import { getCachedPublicPortalResource } from "@/server/services/public-portal-service";
import { withApiGuard } from "@/lib/security/api-guard";
import { getHallOfFameEntries } from "@/server/repositories/profile-repository";
export async function GET(request: Request) {
  return withApiGuard(request, { scope: "api:hall-of-fame:public" }, async () => Response.json({ entries: await getCachedPublicPortalResource("hall-of-fame", {}, getHallOfFameEntries) }));
}
