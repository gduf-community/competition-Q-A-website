
import { clubsData } from "@/lib/data/clubs";
import { withApiGuard } from "@/lib/security/api-guard";
import { resolveClientIp } from "@/lib/security/security-event";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { assertCanManageClubAdmins } from "@/server/permissions/club-permissions";
import { unbindClubAdmin } from "@/server/repositories/club-repository";
import { ClubNotFoundError } from "@/server/errors/club-errors";
import { createClubErrorHandler } from "@/app/api/club-error-response";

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
      requireCurrentAuthorization: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      rateLimit: {
        namespace: "api:admin:clubs:admins:unbind",
        limit: 20,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError: createClubErrorHandler("解绑社团管理员失败。"),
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
