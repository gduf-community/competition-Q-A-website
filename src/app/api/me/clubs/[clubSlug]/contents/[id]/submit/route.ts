import { withApiGuard } from "@/lib/security/api-guard";
import { resolveClientIp } from "@/lib/security/security-event";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import {
  assertCanManageClubContent,
  buildClubPermissionActor,
} from "@/server/permissions/club-permissions";
import { getClubContentById, submitClubContentForReview } from "@/server/repositories/club-repository";
import { ClubNotFoundError } from "@/server/errors/club-errors";
import { createClubErrorHandler } from "@/app/api/club-error-response";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string; id: string }> },
) {
  const { clubSlug, id } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:me:clubs:contents:submit",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:me:clubs:contents:submit",
        limit: 20,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError: createClubErrorHandler("提交审核失败。"),
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const actor = buildClubPermissionActor(sessionUser);

      const existing = await getClubContentById(id);
      if (!existing || existing.clubSlug !== clubSlug) {
        throw new ClubNotFoundError("内容不存在。");
      }
      assertCanManageClubContent(actor, clubSlug);

      await submitClubContentForReview(id, actor.userId, {
        ipAddress: resolveClientIp(guardedRequest),
        userAgent: guardedRequest.headers.get("user-agent"),
        operatorName: sessionUser.name ?? null,
      });

      return jsonWithPrivateNoStore({ data: { id, status: "pending_review" } });
    },
  );
}

