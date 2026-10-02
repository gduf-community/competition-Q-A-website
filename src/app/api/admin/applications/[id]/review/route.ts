import { NextResponse } from "next/server";
import { z } from "zod";

import { hasGlobalDashboardScope, isAdminRole } from "@/lib/auth/authorization";
import { resolveValidOperatorUserId } from "@/lib/auth/operator-session";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { safeEmitSecurityEventFromRequest } from "@/lib/security/security-event";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { getApplicationById } from "@/server/repositories/application-repository";
import { reviewApplicationService } from "@/server/services/application-service";

const reviewSchema = z.object({
  action: z.enum(["approve", "reject", "withdraw", "cancel"]),
  comment: z.string().min(1),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:applications:review",
      auth: true,
      rateLimit: {
        namespace: "api:admin:applications:review",
        limit: 30,
        windowMs: 60_000,
        message: "审核操作过于频繁，请稍后再试。",
      },
      permission(sessionUser) {
        if (!isAdminRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
        const message = error instanceof Error ? error.message : "审核失败";
        return NextResponse.json({ message }, { status: 400 });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await params;
      const body = reviewSchema.parse(await guardedRequest.json());

      const application = await getApplicationById(id);
      if (!application) {
        return NextResponse.json({ message: "报名记录不存在。" }, { status: 404 });
      }

      if (
        !hasGlobalDashboardScope(sessionUser) &&
        !sessionUser.scopedCompetitionIds.includes(application.competitionId)
      ) {
        await safeEmitSecurityEventFromRequest(guardedRequest, {
          source: "admin",
          eventType: "security.permission_denied",
          severity: "medium",
          userId: sessionUser.id!,
          metadata: {
            reason: "admin_application_review_scope_forbidden",
            competitionId: application.competitionId,
          },
        });
        return NextResponse.json({ message: "无权审核该比赛报名。" }, { status: 403 });
      }

      const operatorUserId = await resolveValidOperatorUserId(sessionUser);
      if (!operatorUserId) {
        return NextResponse.json(
          { message: "登录会话已失效，请重新登录后重试。" },
          { status: 401 },
        );
      }

      const nextApplication = await reviewApplicationService({
        id,
        competitionId: application.competitionId,
        action: body.action,
        operator: {
          userId: operatorUserId,
          name: sessionUser.name,
          role: sessionUser.role,
          roles: sessionUser.roles,
          scopedCompetitionIds: sessionUser.scopedCompetitionIds,
        },
        comment: sanitizePlainText(body.comment),
        currentStatus: application.status,
      });

      await reportEvent({
        userId: operatorUserId,
        eventType: "review_registration",
        targetType: "competition",
        targetId: application.competitionId,
        sourcePage: "/api/admin/applications/[id]/review",
        metadata: {
          applicationId: id,
          action: body.action,
          fromStatus: application.status,
          toStatus: nextApplication.status,
        },
      });

      if (body.action === "approve") {
        await reportEvent({
          userId: operatorUserId,
          eventType: "registration_approved",
          targetType: "competition",
          targetId: application.competitionId,
          sourcePage: "/api/admin/applications/[id]/review",
          metadata: {
            applicationId: id,
          },
        });
      }

      return NextResponse.json({ application: nextApplication });
    },
  );
}
