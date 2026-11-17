import { createClubErrorHandler } from "@/app/api/club-error-response";

import { clubsData } from "@/lib/data/clubs";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { buildClubPermissionActor, isClubManager, isClubContentReviewerRole, assertCanManageClubContent, assertCanReviewClubContent } from "@/server/permissions/club-permissions";

/**
 * 平台管理员：获取所有固定社团列表（来自静态配置）。
 * 社团不支持新增，无 POST。
 * GET /api/admin/clubs
 */
export async function GET(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:clubs:list",
      auth: true,
      requireCurrentAuthorization: true,
      permission(sessionUser) {
        const actor = buildClubPermissionActor(sessionUser);
        if (actor.scopedClubSlugs.length) assertCanManageClubContent(actor, actor.scopedClubSlugs[0]);
        else assertCanReviewClubContent(actor);
      },
      onError: createClubErrorHandler("获取社团列表失败。"),
    },
    async ({ sessionUser }) => {
      const actor = buildClubPermissionActor(sessionUser);
      return jsonWithPrivateNoStore({
        data: clubsData.filter(club => isClubManager(actor, club.id) || isClubContentReviewerRole(actor)).map((club) => ({
          slug: club.id,
          name: club.name,
          shortName: club.shortName,
          slogan: club.slogan,
          themeColor: club.themeColor,
          focusAreas: club.focusAreas,
          canManageContent: isClubManager(actor, club.id),
        })),
      });
    },
  );
}
