import { NextResponse } from "next/server";
import { z } from "zod";

import { withApiGuard } from "@/lib/security/api-guard";
import { isMissingRelationError } from "@/lib/db/errors";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { assertCanReviewClubContent } from "@/server/permissions/club-permissions";
import { listContentsForReview } from "@/server/repositories/club-repository";

const queryStatusSchema = z
  .enum(["draft", "pending_review", "published", "rejected", "archived", "offline"])
  .optional();

/**
 * 平台管理员：内容审核列表。
 * GET /api/admin/clubs/contents?status=pending_review&clubSlug=quant-investment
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
        if (isMissingRelationError(error)) {
          return NextResponse.json({ data: [] });
        }
        return NextResponse.json(
          { message: "获取待审核内容失败。" },
          { status: 500 },
        );
      },
    },
    async ({ request: guardedRequest }) => {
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
      // 默认只看待审核队列，除非显式指定其他状态
      const statusFilter = parsedStatus.data ?? "pending_review";

      const contents = await listContentsForReview(clubSlug, statusFilter);
      return jsonWithPrivateNoStore({ data: contents });
    },
  );
}
