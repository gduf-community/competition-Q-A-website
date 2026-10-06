import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { withApiGuard } from "@/lib/security/api-guard";
import { getPublishedExperiencePost } from "@/server/repositories/profile-repository";
export async function GET(request: Request, { params }: { params: Promise<{ id: string; postId: string }> }) {
  return withApiGuard(request, { scope: "api:profiles:experience" }, async () => {
    const { id, postId } = await params; const post = await getPublishedExperiencePost(id, postId);
    return post ? Response.json(await resolvePublicAssetUrls({ post })) : Response.json({ message: "文章不存在。" }, { status: 404 });
  });
}
