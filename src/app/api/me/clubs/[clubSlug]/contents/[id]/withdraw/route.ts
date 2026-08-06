import { withApiGuard } from "@/lib/security/api-guard";
import { resolveClientIp } from "@/lib/security/security-event";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import {
  assertCanManageClubContent,
  buildClubPermissionActor,
} from "@/server/permissions/club-permissions";
import {
  getClubContentById,
  getManagedClubSlugsForUser,
  withdrawClubContent,
} from "@/server/repositories/club-repository";
<<<<<<< HEAD
import { ClubNotFoundError, createClubErrorHandler } from "@/server/errors/club-errors";
=======
import { createClubErrorHandler } from "@/server/errors/club-errors";
>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822

export async function POST(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string; id: string }> },
) {
  const { clubSlug, id } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:me:clubs:contents:withdraw",
      auth: true,
      rateLimit: {
        namespace: "api:me:clubs:contents:withdraw",
        limit: 20,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError: createClubErrorHandler("撤回审核失败。"),
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const actor = await buildClubPermissionActor(
        sessionUser,
        getManagedClubSlugsForUser,
      );

      const existing = await getClubContentById(id);
      if (!existing || existing.clubSlug !== clubSlug) {
        throw new ClubNotFoundError("内容不存在。");
      }
      assertCanManageClubContent(actor, clubSlug);

      await withdrawClubContent(id, actor.userId, {
        ipAddress: resolveClientIp(guardedRequest),
        userAgent: guardedRequest.headers.get("user-agent"),
        operatorName: sessionUser.name ?? null,
      });

      return jsonWithPrivateNoStore({ data: { id, status: "draft" } });
    },
  );
}

