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
import {
  bindClubAdminByEmail,
  listClubAdmins,
} from "@/server/repositories/club-repository";
<<<<<<< HEAD
import { ClubNotFoundError, createClubErrorHandler } from "@/server/errors/club-errors";
import { bindClubAdminSchema } from "@/lib/validation/club-content-schema";




=======
import { ClubNotFoundError, mapClubErrorToStatus } from "@/server/errors/club-errors";
import { bindClubAdminSchema } from "@/lib/validation/club-content-schema";

function onClubError(error: unknown, fallbackMessage: string) {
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
  return NextResponse.json({ message: fallbackMessage }, { status: 500 });
}
>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822

export async function GET(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string }> },
) {
  const { clubSlug } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:admin:clubs:admins:list",
      auth: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
<<<<<<< HEAD
      onError: createClubErrorHandler("获取社团管理员失败。"),
=======
      onError: (error) => onClubError(error, "获取社团管理员失败。"),
>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822
    },
    async () => {
      if (!clubsData.find((c) => c.id === clubSlug)) {
        throw new ClubNotFoundError("社团不存在。");
      }
      const admins = await listClubAdmins(clubSlug);
      return jsonWithPrivateNoStore({ data: admins });
    },
  );
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string }> },
) {
  const { clubSlug } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:admin:clubs:admins:bind",
      auth: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      rateLimit: {
        namespace: "api:admin:clubs:admins:bind",
        limit: 20,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
<<<<<<< HEAD
      onError: createClubErrorHandler("绑定社团管理员失败。"),
=======
      onError: (error) => onClubError(error, "绑定社团管理员失败。"),
>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822
    },
    async ({ request: guardedRequest, sessionUser }) => {
      if (!clubsData.find((c) => c.id === clubSlug)) {
        throw new ClubNotFoundError("社团不存在。");
      }

      const rawBody = await guardedRequest.json();
      const body = bindClubAdminSchema.parse(rawBody);

            await bindClubAdminByEmail(
        clubSlug,
        body.email,
        sessionUser.id!,
        {
          operatorId: sessionUser.id!,
          ipAddress: resolveClientIp(guardedRequest) ?? null,
          userAgent: guardedRequest.headers.get("user-agent"),
          operatorName: sessionUser.name ?? null,
        },
      );

      const admins = await listClubAdmins(clubSlug);
      return jsonWithPrivateNoStore({ data: admins }, { status: 201 });
    },
  );
}
