import { NextResponse } from "next/server";
import { z } from "zod";

import { canAccessDashboard, hasGlobalDashboardScope, isAdminRole } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { assertCanManageCompetitions } from "@/server/permissions/competition-permissions";
import { getSessionCapabilities } from "@/lib/auth/session-capabilities";
import { listAdminCompetitionPage, listCompetitionOptions } from "@/server/repositories/competition-repository";
import { parseSearchQuery, searchParameter, SearchQueryError } from "@/lib/search";
import { createCompetitionService } from "@/server/services/competition-status-service";

import { competitionContent, competitionSchedule, createCompetitionSchema } from "./input";

function mapCreateCompetitionError(error: unknown) {
  if (error instanceof z.ZodError) {
    return { status: 400, message: "比赛参数不合法。" };
  }

  if (error instanceof SyntaxError) {
    return { status: 400, message: "请求体格式不正确。" };
  }

  if (error instanceof Error) {
    if (error.message.startsWith("Invalid date:")) {
      return { status: 400, message: "日期格式不合法。" };
    }

    if (
      error.message.includes("不能小于 2") ||
      error.message.includes("必须早于") ||
      error.message.includes("格式不合法") ||
      error.message.includes("仅支持 http/https")
    ) {
      return { status: 400, message: error.message };
    }

    if (error.message.startsWith("当前角色")) {
      return { status: 403, message: error.message };
    }
  }

  return { status: 500, message: "创建比赛失败，请稍后重试。" };
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  if (params.get("projection") === "official-awards") {
    if (params.size !== 1) return jsonWithPrivateNoStore({ message: "获奖赛事选项不接受其他参数。" }, { status: 400 });
    return withApiGuard(request, {
      scope: "api:admin:competitions:official-awards", auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    }, async ({ sessionUser }) => {
      const scope = getSessionCapabilities(sessionUser);
      if (!scope.canReadOfficialAwards) return jsonWithPrivateNoStore({ message: "Forbidden." }, { status: 403 });
      return jsonWithPrivateNoStore({ competitions: await listCompetitionOptions(scope.officialAwardsCompetitionIds) });
    });
  }
  const sessionUser = await getSessionUser();
  if (!canAccessDashboard(sessionUser)) {
    return NextResponse.json({ message: "Forbidden." }, { status: 403 });
  }

  const ids = hasGlobalDashboardScope(sessionUser) ? null : sessionUser.scopedCompetitionIds;
  try {
    if ([...params.keys()].some(key => !["q", "keyword", "mode", "page", "pageSize", "projection"].includes(key))) throw new SearchQueryError("INVALID_QUERY", "比赛列表参数不合法。");
    const projection = searchParameter(params, "projection");
    if (projection === "options") return jsonWithPrivateNoStore({ competitions: await listCompetitionOptions(ids) });
    if (projection !== null) throw new SearchQueryError("INVALID_QUERY", "比赛投影参数不合法。");
    return jsonWithPrivateNoStore(await listAdminCompetitionPage(ids, parseSearchQuery(params)));
  } catch (error) {
    if (error instanceof SearchQueryError) return jsonWithPrivateNoStore({ message: error.message }, { status: 400 });
    throw error;
  }
}

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:competitions:create",
      auth: true,
      permission(sessionUser) {
        if (!isAdminRole(sessionUser)) {
          throw new Error("Forbidden.");
        }

        assertCanManageCompetitions(sessionUser);
      },
      rateLimit: {
        namespace: "api:admin:competitions:create",
        limit: 10,
        windowMs: 60_000,
        message: "创建操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapCreateCompetitionError(error);
        return NextResponse.json(
          { message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const body = createCompetitionSchema.parse(await guardedRequest.json());
      const schedule = competitionSchedule(body, body.registrationMode, body.maxTeamSize, undefined, body.minTeamSize);
      if (schedule.error !== undefined) {
        return NextResponse.json({ message: schedule.error }, { status: 400 });
      }
      const content = competitionContent(body);
      const competition = await createCompetitionService({
        ...body,
        ...content,
        ...schedule.dates,
        maxTeamSize: schedule.maxTeamSize,
        minTeamSize: schedule.minTeamSize,
        maxAdvisors: body.maxAdvisors ?? 2,
        advisorsRequired: body.advisorsRequired ?? false,
        highlights: content.highlights ?? [],
        subTracks: content.subTracks ?? [],
        timeline: content.timeline ?? [],
        relatedQuestions: content.relatedQuestions ?? [],
        faqs: content.faqs ?? [],
        attachments: content.attachments ?? [],
        createdBy: sessionUser.id,
      }, { userId: sessionUser.id, role: sessionUser.role, roles: sessionUser.roles, scopedCompetitionIds: sessionUser.scopedCompetitionIds });

      await reportEvent({
        userId: sessionUser.id!,
        eventType: "admin.competition.created",
        targetType: "competition",
        targetId: competition.id,
        sourcePage: "/api/admin/competitions",
        metadata: {
          status: competition.status,
        },
      });

      return NextResponse.json({ competition }, { status: 201 });
    },
  );
}
