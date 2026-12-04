import { NextResponse } from "next/server";
import { z } from "zod";
import { bulkApplicationReviewSchema } from "@/lib/contracts/applications";
import { parseSearchQuery, searchParameter, SearchQueryError } from "@/lib/search";

import {
  hasGlobalDashboardScope,
  isAdminRole,
} from "@/lib/auth/authorization";
import { resolveValidOperatorUserId } from "@/lib/auth/operator-session";
import { withApiGuard } from "@/lib/security/api-guard";
import { readApplicationJson } from "@/lib/security/application-json";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { safeEmitSecurityEventFromRequest } from "@/lib/security/security-event";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { listApplicationPage, getApplicationAccessMetadataBatch } from "@/server/repositories/application-repository";
import { listCompetitionOptions } from "@/server/repositories/competition-repository";
import { bulkReviewApplicationsService, BulkReviewUncertainCommitError } from "@/server/services/application-service";
import { assertCanReadRegistrationPII, getRegistrationDataScope, RegistrationDataError } from "@/server/permissions/registration-data-permissions";

const querySchema = z.object({
  keyword: z.string().optional(),
  status: z
    .enum(["draft", "submitted", "approved", "rejected", "withdrawn", "cancelled"])
    .optional(),
  competitionId: z.uuid().optional(),
});

const bulkSchema = bulkApplicationReviewSchema;

export async function GET(request: Request) {
  return withApiGuard(request, {
    scope: "api:admin:applications:read", auth: true, requireCurrentAuthorization: true,
    onError(error) {
      if (error instanceof SearchQueryError) return jsonWithPrivateNoStore({ code: error.code, message: error.message }, { status: 400 });
      return jsonWithPrivateNoStore({ message: error instanceof RegistrationDataError ? error.message : "报名数据暂不可用。" },
        { status: error instanceof RegistrationDataError ? error.status : 503 });
    },
  }, async ({ sessionUser }) => {
  const url = new URL(request.url);
  if ([...url.searchParams.keys()].some(key => !["q", "keyword", "mode", "status", "competitionId", "page", "pageSize"].includes(key))) throw new SearchQueryError("INVALID_QUERY", "报名列表参数不合法。");
  const query = parseSearchQuery(url.searchParams);
  const parsed = querySchema.safeParse({
    keyword: query.q || undefined,
    status: searchParameter(url.searchParams, "status") ?? undefined,
    competitionId: searchParameter(url.searchParams, "competitionId") ?? undefined,
  });

  if (!parsed.success) {
    return jsonWithPrivateNoStore({ message: "筛选参数不合法" }, { status: 400 });
  }

  const scope = getRegistrationDataScope(sessionUser);
  if (!scope.grants.length || (parsed.data.competitionId && scope.allowedCompetitionIds && !scope.allowedCompetitionIds.includes(parsed.data.competitionId))) {
    throw new RegistrationDataError("无权读取该比赛报名个人信息。", 403);
  }

  const page = await listApplicationPage({
    ...parsed.data,
    mode: query.mode,
    allowedCompetitionIds: scope.allowedCompetitionIds,
  }, query.page, query.pageSize);
  const competitionOptions = await listCompetitionOptions(scope.allowedCompetitionIds ?? null);
  return jsonWithPrivateNoStore({ ...page, competitionOptions });
  });
}

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:applications:bulk-review",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "applications:bulk-review",
        limit: 10,
        windowMs: 60_000,
        message: "批量审核操作过于频繁，请稍后再试。",
      },
      permission(sessionUser) {
        if (!isAdminRole(sessionUser) || !getRegistrationDataScope(sessionUser).grants.length) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
        if (error instanceof BulkReviewUncertainCommitError) return jsonWithPrivateNoStore({ code: "COMMIT_UNCERTAIN", message: error.message, confirmedUpdated: error.confirmedUpdated }, { status: 503 });
        if (error instanceof RegistrationDataError) return jsonWithPrivateNoStore({ message: error.message }, { status: error.status });
        const message = error instanceof Error ? error.message : "";
        const safe = /^(报名记录不存在|报名 .* 不属于当前筛选比赛|报名不属于当前筛选比赛|非法状态流转|当前状态不允许|比赛已归档|当前角色无权|没有权限)/.test(message);
        const invalidInput = error instanceof SyntaxError || (error instanceof Error && error.name === "ZodError");
        return NextResponse.json({ message: safe ? message : "审核失败，请检查状态或稍后重试。" }, { status: safe || invalidInput ? 400 : 500 });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const input = await readApplicationJson(guardedRequest);
      if (input instanceof Response) return input;
      const body = bulkSchema.parse(input);
      const metadata = await getApplicationAccessMetadataBatch(body.ids);
      for (const item of metadata) assertCanReadRegistrationPII(sessionUser, item.competitionId);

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
      if (!operatorUserId || !Number.isSafeInteger(sessionUser.sessionVersion) || !sessionUser.sessionExpiresAt || sessionUser.sessionExpiresAt <= Date.now()) {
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
          sessionVersion: sessionUser.sessionVersion,
          sessionExpiresAt: sessionUser.sessionExpiresAt,
        },
      });

      return NextResponse.json(result);
    },
  );
}
