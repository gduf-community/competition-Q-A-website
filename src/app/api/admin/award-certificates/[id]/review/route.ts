import { readOfficialAwardJson } from "@/app/api/official-awards-command";
import { OfficialAwardError } from "@/lib/contracts/official-awards";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  hasGlobalDashboardScope,
  isAdminRole,
} from "@/lib/auth/authorization";
import { isMissingRelationError } from "@/lib/db/errors";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { sanitizeOptionalText } from "@/lib/security/text-sanitize";
import {
  getAwardForReviewById,
  reviewAward,
} from "@/server/repositories/award-showcase-repository";

const reviewSchema = z.object({
  action: z.enum(["approve", "reject"]),
  comment: z.string().max(500).optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

function mapReviewError(error: unknown) {
  if (error instanceof OfficialAwardError) return { status: error.status, message: error.message };
  if (error instanceof z.ZodError) {
    return { status: 400, message: "审核参数不合法。" };
  }

  if (error instanceof SyntaxError) {
    return { status: 400, message: "请求体格式不正确。" };
  }

  if (
    error instanceof Error &&
    error.message === "Award certificate not found."
  ) {
    return { status: 404, message: "奖状记录不存在。" };
  }

  if (
    error instanceof Error &&
    error.message === "Award certificate is not pending."
  ) {
    return { status: 409, message: "只有待审核奖状可以执行审核。" };
  }

  if (isMissingRelationError(error)) {
    return {
      status: 503,
      message: "奖状功能尚未初始化，请先执行数据库迁移。",
    };
  }

  return { status: 500, message: "审核奖状失败，请稍后重试。" };
}

export async function POST(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:award-certificates:review",
      auth: true,
      requireCurrentAuthorization: true,
      permission(sessionUser) {
        if (!isAdminRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      rateLimit: {
        namespace: "api:admin:award-certificates:review",
        limit: 10,
        windowMs: 60_000,
        message: "审核操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapReviewError(error);
        return NextResponse.json(
          { message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await ctx.params;
      const award = await getAwardForReviewById(id);

      if (!award) {
        return NextResponse.json({ message: "奖状记录不存在。" }, { status: 404 });
      }
      if (
        !hasGlobalDashboardScope(sessionUser) &&
        !sessionUser.scopedCompetitionIds.includes(award.competitionId)
      ) {
        return NextResponse.json(
          { message: "无权审核该比赛奖状。" },
          { status: 403 },
        );
      }

      if (award.status !== "pending") {
        return NextResponse.json(
          { message: "只有待审核奖状可以执行审核。" },
          { status: 409 },
        );
      }

      const body = reviewSchema.parse(await readOfficialAwardJson(guardedRequest));
      const sanitizedComment =
        sanitizeOptionalText(body.comment, {
          allowNewline: false,
          emptyToNull: true,
        }) ?? undefined;

      await reviewAward(id, body.action, sessionUser.id!, sanitizedComment);
      await reportEvent({
        userId: sessionUser.id!,
        eventType: "review_award_certificate",
        targetType: "award_certificate",
        targetId: id,
        sourcePage: `/api/admin/award-certificates/${id}/review`,
        metadata: {
          action: body.action,
          competitionId: award.competitionId,
        },
      });

      return NextResponse.json({ success: true });
    },
  );
}
