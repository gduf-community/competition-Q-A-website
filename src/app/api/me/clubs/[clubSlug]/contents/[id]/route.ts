import { updateClubContent } from "@/server/services/club-content-service";

import { withApiGuard } from "@/lib/security/api-guard";
import { resolveClientIp } from "@/lib/security/security-event";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import {
  assertCanManageClubContent,
  EDITABLE_CLUB_CONTENT_STATUSES,
  buildClubPermissionActor,
} from "@/server/permissions/club-permissions";
import {
  deleteClubContent,
  getClubContentById,
} from "@/server/repositories/club-repository";
import { ClubNotFoundError } from "@/server/errors/club-errors";
import { createClubErrorHandler } from "@/app/api/club-error-response";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string; id: string }> },
) {
  const { clubSlug, id } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:me:clubs:contents:get",
      auth: true,
      requireCurrentAuthorization: true,
      onError: createClubErrorHandler("获取内容失败。"),
    },
    async ({ sessionUser }) => {
      const actor = buildClubPermissionActor(sessionUser);
      assertCanManageClubContent(actor, clubSlug);

      const content = await getClubContentById(id);
      if (!content || content.clubSlug !== clubSlug) {
        throw new ClubNotFoundError("内容不存在。");
      }
      return jsonWithPrivateNoStore({ data: content, canEdit: EDITABLE_CLUB_CONTENT_STATUSES.some(status => status === content.status) });
    },
  );
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string; id: string }> },
) {
  const { clubSlug, id } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:me:clubs:contents:update",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:me:clubs:contents:update",
        limit: 20,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError: createClubErrorHandler("更新内容失败。"),
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const actor = buildClubPermissionActor(sessionUser);

      const updated = await updateClubContent(
        id,
        actor,
        clubSlug,
        await guardedRequest.json(),
        {
          ipAddress: resolveClientIp(guardedRequest),
          userAgent: guardedRequest.headers.get("user-agent"),
          operatorName: sessionUser.name ?? null,
        },
      );

      return jsonWithPrivateNoStore({ data: updated });
    },
  );
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string; id: string }> },
) {
  const { clubSlug, id } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:me:clubs:contents:delete",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:me:clubs:contents:delete",
        limit: 10,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError: createClubErrorHandler("删除内容失败。"),
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const actor = buildClubPermissionActor(sessionUser);

      const existing = await getClubContentById(id);
      if (!existing || existing.clubSlug !== clubSlug) {
        throw new ClubNotFoundError("内容不存在。");
      }
      assertCanManageClubContent(actor, clubSlug);

      await deleteClubContent(id, actor.userId, {
        ipAddress: resolveClientIp(guardedRequest),
        userAgent: guardedRequest.headers.get("user-agent"),
        operatorName: sessionUser.name ?? null,
      });

      return jsonWithPrivateNoStore({ data: { id } });
    },
  );
}
