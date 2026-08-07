import { NextResponse } from "next/server";

import { clubsData } from "@/lib/data/clubs";
import { withApiGuard } from "@/lib/security/api-guard";
import { isMissingRelationError } from "@/lib/db/errors";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { isPlatformAdminRole } from "@/server/permissions/club-permissions";
import { getManagedClubSlugsForUser } from "@/server/repositories/club-repository";

/**
 * 返回当前登录用户可管理的社团列表。
 * 平台管理员返回全部固定社团；普通用户返回在 club_admin 表中绑定的社团。
 * GET /api/me/clubs
 */
export async function GET(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:me:clubs:list",
      auth: true,
      onError(error) {
        if (isMissingRelationError(error)) {
          return NextResponse.json({ data: [] });
        }
        return NextResponse.json(
          { message: "获取我管理的社团失败。" },
          { status: 500 },
        );
      },
    },
    async ({ sessionUser }) => {
      if (!sessionUser.id) {
        return NextResponse.json({ message: "请先登录。" }, { status: 401 });
      }

      const toResponse = (slug: string) => {
        const club = clubsData.find((c) => c.id === slug);
        if (!club) return null;
        return { slug: club.id, name: club.name, shortName: club.shortName };
      };

      if (isPlatformAdminRole(sessionUser)) {
        return jsonWithPrivateNoStore({
          data: clubsData.map((club) => ({
            slug: club.id,
            name: club.name,
            shortName: club.shortName,
          })),
        });
      }

      const managedSlugs = await getManagedClubSlugsForUser(sessionUser.id);
      if (managedSlugs.length === 0) {
        return jsonWithPrivateNoStore({ data: [] });
      }

      const data = managedSlugs.map(toResponse).filter(Boolean);
      return jsonWithPrivateNoStore({ data });
    },
  );
}
