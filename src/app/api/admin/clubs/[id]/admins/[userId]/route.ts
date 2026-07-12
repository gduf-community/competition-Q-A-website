import { NextResponse } from "next/server";

import { withApiGuard } from "@/lib/security/api-guard";
import { isMissingRelationError } from "@/lib/db/errors";
import { resolveClientIp } from "@/lib/security/security-event";
import { assertCanManageClubAdmins } from "@/server/permissions/club-permissions";
import {
  getClubById,
  logContentOperation,
  unbindClubAdmin,
} from "@/server/repositories/club-repository";
import { ClubNotFoundError, mapClubErrorToStatus } from "@/server/errors/club-errors";

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string; userId: string }> },
) {
  const { id, userId } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:admin:clubs:admins:unbind",
      auth: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      rateLimit: {
        namespace: "api:admin:clubs:admins:unbind",
        limit: 20,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const status = mapClubErrorToStatus(error);
        if (status) {
          return NextResponse.json(
            { message: (error as Error).message },
            { status },
          );
        }
        if (isMissingRelationError(error)) {
          return NextResponse.json(
            { message: "社团功能尚未就绪，请联系管理员执行数据库迁移。" },
            { status: 503 },
          );
        }
        return NextResponse.json(
          { message: "解绑社团管理员失败。" },
          { status: 500 },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const club = await getClubById(id);
      if (!club) throw new ClubNotFoundError("社团不存在。");

      await unbindClubAdmin(id, userId);

      await logContentOperation(
        null,
        sessionUser.id!,
        "admin_unbind",
        null,
        null,
        `解绑社团管理员：club=${id} user=${userId}`,
        resolveClientIp(guardedRequest) ?? undefined,
        guardedRequest.headers.get("user-agent") ?? undefined,
      );

      return NextResponse.json({ data: { clubId: id, userId } });
    },
  );
}
