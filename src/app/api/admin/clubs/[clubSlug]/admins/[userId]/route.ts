import { NextResponse } from "next/server";

import { clubsData } from "@/lib/data/clubs";
import { withApiGuard } from "@/lib/security/api-guard";
<<<<<<< HEAD
=======
import { isMissingRelationError } from "@/lib/db/errors";
>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822
import { resolveClientIp } from "@/lib/security/security-event";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { assertCanManageClubAdmins } from "@/server/permissions/club-permissions";
import { unbindClubAdmin } from "@/server/repositories/club-repository";
<<<<<<< HEAD
import { ClubNotFoundError, createClubErrorHandler } from "@/server/errors/club-errors";
=======
import { ClubNotFoundError, mapClubErrorToStatus } from "@/server/errors/club-errors";
>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string; userId: string }> },
) {
  const { clubSlug, userId } = await params;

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
<<<<<<< HEAD
            onError: createClubErrorHandler("解绑社团管理员失败。"),
=======
      onError(error) {
        const status = mapClubErrorToStatus(error);
        if (status) {
          return NextResponse.json({ message: (error as Error).message }, { status });
        }
        if (isMissingRelationError(error)) {
          return NextResponse.json(
            { message: "社团功能尚未就绪，请联系管理员执行数据库迁移。" },
            { status: 503 },
          );
        }
        return NextResponse.json({ message: "解绑社团管理员失败。" }, { status: 500 });
      },
>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822
    },
    async ({ request: guardedRequest, sessionUser }) => {
      if (!clubsData.find((c) => c.id === clubSlug)) {
        throw new ClubNotFoundError("社团不存在。");
      }

      await unbindClubAdmin(clubSlug, userId, {
        operatorId: sessionUser.id!,
        ipAddress: resolveClientIp(guardedRequest) ?? null,
        userAgent: guardedRequest.headers.get("user-agent"),
        operatorName: sessionUser.name ?? null,
      });

      return jsonWithPrivateNoStore({ data: { clubSlug, userId } });
    },
  );
}
