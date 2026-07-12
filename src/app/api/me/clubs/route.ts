import { NextResponse } from "next/server";

import { withApiGuard } from "@/lib/security/api-guard";
import { isMissingRelationError } from "@/lib/db/errors";
import { isPlatformAdminRole } from "@/server/permissions/club-permissions";
import {
  getManagedClubIdsForUser,
  listAllClubs,
} from "@/server/repositories/club-repository";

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

      // 平台管理员可管理所有社团；普通用户仅返回其在 club_admin 中绑定的社团。
      if (isPlatformAdminRole(sessionUser.role)) {
        const clubList = await listAllClubs();
        return NextResponse.json({
          data: clubList.map((club) => ({
            id: club.id,
            slug: club.slug,
            name: club.name,
            shortName: club.shortName,
            isActive: club.isActive,
          })),
        });
      }

      const managedClubIds = await getManagedClubIdsForUser(sessionUser.id);
      if (managedClubIds.length === 0) {
        return NextResponse.json({ data: [] });
      }

      const allClubs = await listAllClubs();
      const managedSet = new Set(managedClubIds);
      const managedClubs = allClubs.filter((club) => managedSet.has(club.id));

      return NextResponse.json({
        data: managedClubs.map((club) => ({
          id: club.id,
          slug: club.slug,
          name: club.name,
          shortName: club.shortName,
          isActive: club.isActive,
        })),
      });
    },
  );
}
