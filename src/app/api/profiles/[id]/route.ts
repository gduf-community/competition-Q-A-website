import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { getPublicProfile } from "@/server/repositories/profile-repository";
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withApiGuard(request, {
    scope: "api:profiles:public",
    redactErrorDetails: true,
    onError() {
      return jsonWithPrivateNoStore({ code: "UNAVAILABLE", message: "人物资料暂不可用。" }, { status: 503 });
    },
  }, async () => {
    const { id } = await params; const profile = await getPublicProfile(id);
    return profile
      ? jsonWithPrivateNoStore(await resolvePublicAssetUrls({ profile }))
      : jsonWithPrivateNoStore({ code: "NOT_FOUND", message: "人物不存在。" }, { status: 404 });
  });
}
