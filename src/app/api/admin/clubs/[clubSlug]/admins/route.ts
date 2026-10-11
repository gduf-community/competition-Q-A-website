
import { clubsData } from "@/lib/data/clubs";
import { withApiGuard } from "@/lib/security/api-guard";
import { resolveClientIp } from "@/lib/security/security-event";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { assertCanManageClubAdmins } from "@/server/permissions/club-permissions";
import {
  bindClubAdminByEmail,
  listClubAdmins,
} from "@/server/repositories/club-repository";
import { ClubNotFoundError } from "@/server/errors/club-errors";
import { createClubErrorHandler } from "@/app/api/club-error-response";
import { bindClubAdminSchema } from "@/lib/validation/club-content-schema";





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
      requireCurrentAuthorization: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      onError: createClubErrorHandler("获取社团管理员失败。"),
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
      requireCurrentAuthorization: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      rateLimit: {
        namespace: "api:admin:clubs:admins:bind",
        limit: 20,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError: createClubErrorHandler("绑定社团管理员失败。"),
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
