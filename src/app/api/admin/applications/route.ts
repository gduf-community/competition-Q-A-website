import { NextResponse } from "next/server";
import { z } from "zod";

import {
  canAccessDashboard,
  hasGlobalDashboardScope,
  isAdminRole,
} from "@/lib/auth/authorization";
import { resolveValidOperatorUserId } from "@/lib/auth/operator-session";
import { getSessionUser } from "@/lib/auth/session";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { safeEmitSecurityEventFromRequest } from "@/lib/security/security-event";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { listApplicationsWithFilters } from "@/server/repositories/application-repository";
import { bulkReviewApplicationsService } from "@/server/services/application-service";

const querySchema = z.object({
  keyword: z.string().optional(),
  status: z
    .enum(["draft", "submitted", "approved", "rejected", "withdrawn", "cancelled"])
    .optional(),
  competitionId: z.string().optional(),
});

const bulkSchema = z.object({
  ids: z.array(z.string().min(1)).min(1, "至少选择一条记录"),
  action: z.enum(["approve", "reject", "withdraw", "cancel"]),
  comment: z.string().min(1, "请填写批量处理备注"),
  competitionId: z.string().optional(),
});

export async function GET(request: Request) {
  const sessionUser = await getSessionUser();
  if (!canAccessDashboard(sessionUser)) {
    await safeEmitSecurityEventFromRequest(request, {
      source: "admin",
      eventType: "security.permission_denied",
      severity: "medium",
      userId: sessionUser.id ?? null,
      metadata: {
        reason: "admin_applications_get_forbidden",
      },
    });
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  const url = new URL(request.url);
  const parsed = querySchema.safeParse({
    keyword: url.searchParams.get("keyword")?.trim() || undefined,
    status: url.searchParams.get("status")?.trim() || undefined,
    competitionId: url.searchParams.get("competitionId")?.trim() || undefined,
  });

  if (!parsed.success) {
    return NextResponse.json({ message: "筛选参数不合法" }, { status: 400 });
  }

  if (
    !hasGlobalDashboardScope(sessionUser) &&
    parsed.data.competitionId &&
    !sessionUser.scopedCompetitionIds.includes(parsed.data.competitionId)
  ) {
    await safeEmitSecurityEventFromRequest(request, {
      source: "admin",
      eventType: "security.permission_denied",
      severity: "medium",
      userId: sessionUser.id ?? null,
      metadata: {
        reason: "admin_applications_get_scope_forbidden",
        competitionId: parsed.data.competitionId,
      },
    });
    return NextResponse.json({ message: "无权访问该比赛数据" }, { status: 403 });
  }

  const applications = await listApplicationsWithFilters({
    ...parsed.data,
    allowedCompetitionIds:
      hasGlobalDashboardScope(sessionUser)
        ? undefined
        : sessionUser.scopedCompetitionIds,
  });
  return jsonWithPrivateNoStore({ applications });
}

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:applications:bulk-review",
      auth: true,
      rateLimit: {
        namespace: "api:admin:applications:bulk-review",
        limit: 10,
        windowMs: 60_000,
        message: "批量审核操作过于频繁，请稍后再试。",
      },
      permission(sessionUser) {
        if (!isAdminRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
        const message = error instanceof Error ? error.message : "批量处理失败";
        return NextResponse.json({ message }, { status: 400 });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const body = bulkSchema.parse(await guardedRequest.json());

      if (!hasGlobalDashboardScope(sessionUser) && !body.competitionId) {
        return NextResponse.json(
          { message: "请先按比赛筛选，再执行批量审核" },
          { status: 400 },
        );
      }

      if (
        !hasGlobalDashboardScope(sessionUser) &&
        body.competitionId &&
        !sessionUser.scopedCompetitionIds.includes(body.competitionId)
      ) {
        await safeEmitSecurityEventFromRequest(guardedRequest, {
          source: "admin",
          eventType: "security.permission_denied",
          severity: "medium",
          userId: sessionUser.id ?? null,
          metadata: {
            reason: "admin_applications_bulk_scope_forbidden",
            competitionId: body.competitionId,
          },
        });
        return NextResponse.json({ message: "无权处理该比赛报名" }, { status: 403 });
      }

      const operatorUserId = await resolveValidOperatorUserId(sessionUser);
      if (!operatorUserId) {
        return NextResponse.json(
          { message: "登录会话已失效，请重新登录后重试。" },
          { status: 401 },
        );
      }

      const result = await bulkReviewApplicationsService({
        ids: body.ids,
        competitionId: body.competitionId,
        action: body.action,
        comment: sanitizePlainText(body.comment),
        operator: {
          userId: operatorUserId,
          name: sessionUser.name,
          role: sessionUser.role,
          roles: sessionUser.roles,
          scopedCompetitionIds: sessionUser.scopedCompetitionIds,
        },
      });

      return NextResponse.json(result);
    },
  );
}
