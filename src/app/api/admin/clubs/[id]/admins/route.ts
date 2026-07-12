import { NextResponse } from "next/server";

import { withApiGuard } from "@/lib/security/api-guard";
import { isMissingRelationError } from "@/lib/db/errors";
import { resolveClientIp } from "@/lib/security/security-event";
import { assertCanManageClubAdmins } from "@/server/permissions/club-permissions";
import {
  bindClubAdmin,
  getClubById,
  listClubAdmins,
  logContentOperation,
} from "@/server/repositories/club-repository";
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

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:admin:clubs:admins:list",
      auth: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      onError: (error) => onClubError(error, "获取社团管理员失败。"),
    },
    async () => {
      const club = await getClubById(id);
      if (!club) throw new ClubNotFoundError("社团不存在。");
      const admins = await listClubAdmins(id);
      return NextResponse.json({ data: admins });
    },
  );
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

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
      onError: (error) => onClubError(error, "绑定社团管理员失败。"),
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const rawBody = await guardedRequest.json();
      const body = bindClubAdminSchema.parse(rawBody);

      await bindClubAdmin(id, body.userId, sessionUser.id!);

      await logContentOperation(
        null,
        sessionUser.id!,
        "admin_bind",
        null,
        null,
        `绑定社团管理员：club=${id} user=${body.userId}`,
        resolveClientIp(guardedRequest) ?? undefined,
        guardedRequest.headers.get("user-agent") ?? undefined,
      );

      const admins = await listClubAdmins(id);
      return NextResponse.json({ data: admins }, { status: 201 });
    },
  );
}
