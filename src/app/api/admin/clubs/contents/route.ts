import { NextResponse } from "next/server";
import { z } from "zod";

import { withApiGuard } from "@/lib/security/api-guard";
import { isMissingRelationError } from "@/lib/db/errors";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { assertCanReviewClubContent, buildClubPermissionActor, getAllowedClubContentActions } from "@/server/permissions/club-permissions";
import { listContentsForReview } from "@/server/repositories/club-repository";
import { ClubValidationError } from "@/server/errors/club-errors";
import { clubApiErrorResponse } from "@/app/api/club-error-response";

const queryStatusSchema = z
  .enum(["draft", "pending_review", "published", "rejected", "archived", "offline"])
  .optional();

/**
 * 平台治理只读列表；旧审核动作已退役，默认只列已发布内容供强制下线。
 */
export async function GET(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:clubs:contents:list",
      auth: true,
      requireCurrentAuthorization: true,
      permission: (sessionUser) => assertCanReviewClubContent(sessionUser),
      onError(error) {
        if (error instanceof ClubValidationError) return clubApiErrorResponse(error, "获取社团内容失败。");
        if (isMissingRelationError(error)) {
          return NextResponse.json({ data: [] });
        }
        return NextResponse.json(
          { message: "获取待审核内容失败。" },
          { status: 500 },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { searchParams } = new URL(guardedRequest.url);
      const clubSlug = searchParams.get("clubSlug") ?? undefined;
      const parsedStatus = queryStatusSchema.safeParse(
        searchParams.get("status") ?? undefined,
      );
      if (!parsedStatus.success) {
        return NextResponse.json(
          { message: "无效的状态参数。" },
          { status: 400 },
        );
      }
      // 默认只列已发布内容，除非显式指定其他状态。
      const statusFilter = parsedStatus.data ?? "published";

      const contents = await listContentsForReview(clubSlug, statusFilter);
      const actor = buildClubPermissionActor(sessionUser);
      return jsonWithPrivateNoStore({ data: contents.map(content => ({ ...content, allowedActions: getAllowedClubContentActions(actor, content) })) });
    },
  );
}
