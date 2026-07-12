import { NextResponse } from "next/server";

import { withApiGuard } from "@/lib/security/api-guard";
import { isMissingRelationError } from "@/lib/db/errors";
import { resolveClientIp } from "@/lib/security/security-event";
import {
  assertCanManageClubContent,
  buildClubPermissionActor,
} from "@/server/permissions/club-permissions";
import {
  getClubContentById,
  getManagedClubIdsForUser,
  submitClubContentForReview,
} from "@/server/repositories/club-repository";
import { ClubNotFoundError, mapClubErrorToStatus } from "@/server/errors/club-errors";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ clubId: string; id: string }> },
) {
  const { clubId, id } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:me:clubs:contents:submit",
      auth: true,
      rateLimit: {
        namespace: "api:me:clubs:contents:submit",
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
        return NextResponse.json({ message: "提交审核失败。" }, { status: 500 });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const actor = await buildClubPermissionActor(
        sessionUser,
        getManagedClubIdsForUser,
      );

      const existing = await getClubContentById(id);
      if (!existing || existing.clubId !== clubId) {
        throw new ClubNotFoundError("内容不存在。");
      }
      assertCanManageClubContent(actor, clubId);

      await submitClubContentForReview(id, actor.userId, {
        ipAddress: resolveClientIp(guardedRequest),
        userAgent: guardedRequest.headers.get("user-agent"),
      });

      return NextResponse.json({ data: { id, status: "pending_review" } });
    },
  );
}
