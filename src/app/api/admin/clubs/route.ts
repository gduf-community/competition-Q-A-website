import { NextResponse } from "next/server";

import { clubsData } from "@/lib/data/clubs";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { assertCanManageClubAdmins } from "@/server/permissions/club-permissions";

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
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      onError() {
        return NextResponse.json({ message: "获取社团列表失败。" }, { status: 500 });
      },
    },
    async () => {
      return jsonWithPrivateNoStore({
        data: clubsData.map((club) => ({
          slug: club.id,
          name: club.name,
          shortName: club.shortName,
          slogan: club.slogan,
          coverImage: club.coverImage,
          themeColor: club.themeColor,
          focusAreas: club.focusAreas,
        })),
      });
    },
  );
}
