import { NextResponse } from "next/server";
import { z } from "zod";

import {
  canAccessDashboard,
  hasGlobalDashboardScope,
  isAdminRole,
} from "@/lib/auth/authorization";
import { resolveValidOperatorUserId } from "@/lib/auth/operator-session";
import { getSessionUser } from "@/lib/auth/session";
import { createCsrfErrorResponse } from "@/lib/security/api-guard";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import {
  enforceRateLimit,
  RateLimitExceededError,
  resolveRateLimitClientKey,
} from "@/lib/security/rate-limit";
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
  return NextResponse.json({ applications });
}

export async function POST(request: Request) {
  let sessionUserId: string | null = null;
  try {
    assertSameOrigin(request);

    const body = bulkSchema.parse(await request.json());
    const sessionUser = await getSessionUser();
    sessionUserId = sessionUser.id ?? null;
    if (!isAdminRole(sessionUser)) {
      await safeEmitSecurityEventFromRequest(request, {
        source: "admin",
        eventType: "security.permission_denied",
        severity: "medium",
        userId: sessionUserId,
        metadata: {
          reason: "admin_applications_bulk_forbidden",
        },
      });
      return NextResponse.json({ message: "无权执行该操作" }, { status: 403 });
    }
    const rateLimitKey = resolveRateLimitClientKey(request, sessionUser.id);
    await enforceRateLimit({
      namespace: "api:admin:applications:bulk-review",
      key: rateLimitKey,
      limit: 10,
      windowMs: 60_000,
      message: "批量审核操作过于频繁，请稍后再试。",
    });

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
        scopedCompetitionIds: sessionUser.scopedCompetitionIds,
      },
    });

    return NextResponse.json(result);
  } catch (error) {
    const csrfResponse = createCsrfErrorResponse(error);
    if (csrfResponse) {
      return csrfResponse;
    }
    if (error instanceof RateLimitExceededError) {
      await safeEmitSecurityEventFromRequest(request, {
        source: "admin",
        eventType: "security.rate_limited",
        severity: "medium",
        userId: sessionUserId,
        status: 429,
        metadata: {
          namespace: "api:admin:applications:bulk-review",
        },
      });
      return NextResponse.json(
        { message: error.message },
        {
          status: 429,
          headers: { "Retry-After": String(error.retryAfterSeconds) },
        },
      );
    }
    const message = error instanceof Error ? error.message : "批量处理失败";
    return NextResponse.json({ message }, { status: 400 });
  }
}
