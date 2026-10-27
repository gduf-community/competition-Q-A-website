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
import {
  deleteAwardById,
  getAwardForReviewById,
  updateAwardHomepageShowcase,
} from "@/server/repositories/award-showcase-repository";

const updateAwardShowcaseSchema = z.object({
  showOnHomepage: z.boolean(),
  displayOrder: z.number().int().min(0).max(999),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

function mapUpdateError(error: unknown) {
  if (error instanceof OfficialAwardError) return { status: error.status, message: error.message };
  if (error instanceof z.ZodError) {
    return { status: 400, message: "首页展示参数不合法。" };
  }

  if (error instanceof SyntaxError) {
    return { status: 400, message: "请求体格式不正确。" };
  }

  if (error instanceof Error) {
    if (error.message === "Award certificate not found.") {
      return { status: 404, message: "奖状记录不存在。" };
    }
    if (error.message === "Only approved awards can be shown on homepage.") {
      return { status: 400, message: "只有审核通过的奖状才能展示到首页。" };
    }
  }

  if (isMissingRelationError(error)) {
    return {
      status: 503,
      message: "奖状功能尚未初始化，请先执行数据库迁移。",
    };
  }

  return { status: 500, message: "更新首页展示状态失败，请稍后重试。" };
}

function mapDeleteError(error: unknown) {
  if (error instanceof OfficialAwardError) return { status: error.status, message: error.message };
  if (error instanceof Error && error.message === "Award certificate not found.") {
    return { status: 404, message: "奖状记录不存在。" };
  }

  if (isMissingRelationError(error)) {
    return {
      status: 503,
      message: "奖状功能尚未初始化，请先执行数据库迁移。",
    };
  }

  return { status: 500, message: "撤回奖状失败，请稍后重试。" };
}

export async function PATCH(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:award-certificates:update",
      auth: true,
      requireCurrentAuthorization: true,
      permission(sessionUser) {
        if (!isAdminRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
        const mapped = mapUpdateError(error);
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
          { message: "无权管理该比赛奖状的首页展示状态。" },
          { status: 403 },
        );
      }

      const body = updateAwardShowcaseSchema.parse(await readOfficialAwardJson(guardedRequest));

      await updateAwardHomepageShowcase(id, body);
      await reportEvent({
        userId: sessionUser.id!,
        eventType: "update_award_homepage_showcase",
        targetType: "award_certificate",
        targetId: id,
        sourcePage: `/api/admin/award-certificates/${id}`,
        metadata: {
          competitionId: award.competitionId,
          showOnHomepage: body.showOnHomepage,
          displayOrder: body.displayOrder,
        },
      });

      return NextResponse.json({ success: true });
    },
  );
}

export async function DELETE(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:award-certificates:delete",
      auth: true,
      requireCurrentAuthorization: true,
      permission(sessionUser) {
        if (!isAdminRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
        const mapped = mapDeleteError(error);
        return NextResponse.json(
          { message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ sessionUser }) => {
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
          { message: "无权撤回该比赛奖状。" },
          { status: 403 },
        );
      }

      await deleteAwardById(id);
      await reportEvent({
        userId: sessionUser.id!,
        eventType: "delete_award_certificate",
        targetType: "award_certificate",
        targetId: id,
        sourcePage: `/api/admin/award-certificates/${id}`,
        metadata: {
          competitionId: award.competitionId,
        },
      });

      return NextResponse.json({ success: true });
    },
  );
}
