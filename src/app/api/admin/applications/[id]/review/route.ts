import { NextResponse } from "next/server";
import { applicationReviewSchema } from "@/lib/contracts/applications";

import { hasGlobalDashboardScope, isAdminRole } from "@/lib/auth/authorization";
import { resolveValidOperatorUserId } from "@/lib/auth/operator-session";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { readApplicationJson } from "@/lib/security/application-json";
import { safeEmitSecurityEventFromRequest } from "@/lib/security/security-event";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { getApplicationById, getApplicationAccessMetadata } from "@/server/repositories/application-repository";
import { assertCanReadRegistrationPII, getRegistrationDataScope, RegistrationDataError } from "@/server/permissions/registration-data-permissions";
import { reviewApplicationService } from "@/server/services/application-service";

const reviewSchema = applicationReviewSchema;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:applications:review",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "applications:review",
        limit: 30,
        windowMs: 60_000,
        message: "审核操作过于频繁，请稍后再试。",
      },
      permission(sessionUser) {
        if (!isAdminRole(sessionUser) || !getRegistrationDataScope(sessionUser).grants.length) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
        if (error instanceof RegistrationDataError) return NextResponse.json({ message: error.message }, { status: error.status });
        const message = error instanceof Error ? error.message : "";
        const safe = /^(报名记录不存在|报名 .* 不属于当前筛选比赛|报名不属于当前筛选比赛|非法状态流转|当前状态不允许|比赛已归档|当前角色无权|没有权限)/.test(message);
        const invalidInput = error instanceof SyntaxError || (error instanceof Error && error.name === "ZodError");
        return NextResponse.json({ message: safe ? message : "审核失败，请检查状态或稍后重试。" }, { status: safe || invalidInput ? 400 : 500 });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await params;
      const input = await readApplicationJson(guardedRequest);
      if (input instanceof Response) return input;
      const body = reviewSchema.parse(input);

      const metadata = await getApplicationAccessMetadata(id);
      if (metadata) assertCanReadRegistrationPII(sessionUser, metadata.competitionId);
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
      if (!operatorUserId || !Number.isSafeInteger(sessionUser.sessionVersion) || !sessionUser.sessionExpiresAt || sessionUser.sessionExpiresAt <= Date.now()) {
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
          sessionVersion: sessionUser.sessionVersion,
          sessionExpiresAt: sessionUser.sessionExpiresAt,
        },
        comment: sanitizePlainText(body.comment),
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
