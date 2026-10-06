import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { withApiGuard } from "@/lib/security/api-guard";
import { getPublicProfile } from "@/server/repositories/profile-repository";
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withApiGuard(request, { scope: "api:profiles:public" }, async () => {
    const { id } = await params; const profile = await getPublicProfile(id);
    return profile ? Response.json(await resolvePublicAssetUrls({ profile })) : Response.json({ message: "人物不存在。" }, { status: 404 });
  });
}
