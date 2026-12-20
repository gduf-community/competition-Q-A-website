import { NextResponse } from "next/server";
import { z } from "zod";

import { canAccessDashboard, isAdminRole } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { assertCanManageCompetitions } from "@/server/permissions/competition-permissions";
import {
  deleteCompetition,
  getCompetitionById,
  listAdminCompetitionAttachments,
} from "@/server/repositories/competition-repository";
import { getCurrentPublication, RegistrationHistoryConflictError } from "@/server/repositories/competition-registration-history";
import { CompetitionStatusConflictError, updateCompetitionService } from "@/server/services/competition-status-service";

import { competitionContent, competitionSchedule, updateCompetitionSchema } from "../input";

function mapCompetitionMutationError(
  error: unknown,
  fallbackMessage: string,
) {
  const databaseError = error instanceof Error ? ((error as Error & { cause?: unknown }).cause ?? error) as { code?: string; constraint?: string } : undefined;
  if (["23503", "23001"].includes(databaseError?.code ?? "") && databaseError?.constraint?.includes("official_award")) {
    return { status: 409, message: "比赛关联官方获奖来源或事实，不能删除历史。" };
  }
  if (error instanceof CompetitionStatusConflictError || error instanceof RegistrationHistoryConflictError) {
    return { status: 409, message: error.message };
  }

  if (error instanceof z.ZodError) {
    return { status: 400, message: "比赛参数不合法。" };
  }

  if (error instanceof SyntaxError) {
    return { status: 400, message: "请求体格式不正确。" };
  }

  if (error instanceof Error) {
    if (error.message === "Competition not found.") {
      return { status: 404, message: error.message };
    }

    if (error.message.startsWith("Invalid date:")) {
      return { status: 400, message: "日期格式不合法。" };
    }

    if (error.message.startsWith("当前角色")) {
      return { status: 403, message: error.message };
    }

    if (
      error.message.includes("不能小于 2") ||
      error.message.includes("必须早于") ||
      error.message.includes("格式不合法") ||
      error.message.includes("仅支持 http/https")
    ) {
      return { status: 400, message: error.message };
    }
  }

  return { status: 500, message: fallbackMessage };
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const sessionUser = await getSessionUser({ requireCurrentAuthorization: true });
    if (!canAccessDashboard(sessionUser)) {
      return NextResponse.json({ message: "Forbidden." }, { status: 403 });
    }

    const { id } = await params;
    const competition = await getCompetitionById(id);
    if (!competition) {
      return NextResponse.json({ message: "Competition not found." }, { status: 404 });
    }

    assertCanManageCompetitions(sessionUser, id);
    const attachmentRecords = await listAdminCompetitionAttachments(id);
    return jsonWithPrivateNoStore({
      registrationPublication: await getCurrentPublication(id),
      competition: {
        ...competition,
        // Stable row references preserve same-name and legacy-key attachments
        // without recreating their identity or visibility on an ordinary edit.
        attachments: attachmentRecords.map((item) => `${item.name}|||id:${item.id}`),
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("当前角色")) {
      return NextResponse.json({ message: error.message }, { status: 403 });
    }
    return NextResponse.json(
      { message: "Failed to load competition." },
      { status: 500 },
    );
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:competitions:update",
      requireCurrentAuthorization: true,
      redactErrorDetails: true,
      auth: true,
      permission(sessionUser) {
        if (!isAdminRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      rateLimit: {
        namespace: "api:admin:competitions:update",
        limit: 30,
        windowMs: 60_000,
        message: "更新操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapCompetitionMutationError(
          error,
          "Failed to update competition.",
        );
        return NextResponse.json(
          { message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await params;
      const current = await getCompetitionById(id);
      if (!current) {
        return NextResponse.json({ message: "Competition not found." }, { status: 404 });
      }

      assertCanManageCompetitions(sessionUser, id);

      const body = updateCompetitionSchema.parse(await guardedRequest.json());
      const mode = body.registrationMode ?? current.registrationMode;
      const size = body.maxTeamSize ?? current.maxTeamSize ?? (current.registrationMode === "team" ? 5 : 1);
      const minSize = body.minTeamSize ?? current.minTeamSize;
      const schedule = competitionSchedule(body, mode, size, current, minSize);
      if (schedule.error !== undefined) {
        return NextResponse.json({ message: schedule.error }, { status: 400 });
      }
      const updatePayload = {
        ...competitionContent(body),
        ...schedule.dates,
        title: body.title,
        category: body.category,
        competitionYear: body.competitionYear,
        recognition: body.recognition,
        summary: body.summary,
        department: body.department,
        registrationMode: body.registrationMode,
        maxTeamSize: body.maxTeamSize === undefined && body.registrationMode === undefined
          ? undefined
          : schedule.maxTeamSize,
        minTeamSize: body.minTeamSize === undefined && body.registrationMode === undefined
          ? undefined
          : schedule.minTeamSize,
        maxAdvisors: body.maxAdvisors,
        advisorsRequired: body.advisorsRequired,
      };

      const refreshed = await updateCompetitionService({
        competitionId: id, changes: updatePayload, toStatus: body.status, registrationHistory: body.registrationHistory,
        reason: body.statusReason === undefined ? undefined : sanitizePlainText(body.statusReason),
        operator: { userId: sessionUser.id!, role: sessionUser.role, roles: sessionUser.roles,
          scopedCompetitionIds: sessionUser.scopedCompetitionIds },
      });

      await reportEvent({
        userId: sessionUser.id ?? null,
        eventType: "admin.competition.updated",
        targetType: "competition",
        targetId: id,
        sourcePage: "/api/admin/competitions/[id]",
        referrer: guardedRequest.headers.get("referer"),
        metadata: {
          method: guardedRequest.method,
          fromStatus: current.status,
          toStatus: body.status ?? current.status,
        },
      });

      return NextResponse.json({ competition: refreshed });
    },
  );
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:competitions:delete",
      auth: true,
      permission(sessionUser) {
        if (!isAdminRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      rateLimit: {
        namespace: "api:admin:competitions:delete",
        limit: 10,
        windowMs: 60_000,
        message: "删除操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapCompetitionMutationError(
          error,
          "Failed to delete competition.",
        );
        return NextResponse.json(
          { message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await params;
      assertCanManageCompetitions(sessionUser, id);

      const deleted = await deleteCompetition(id);
      if (!deleted) {
        return NextResponse.json({ message: "Competition not found." }, { status: 404 });
      }

      await reportEvent({
        userId: sessionUser.id ?? null,
        eventType: "admin.competition.updated",
        targetType: "competition",
        targetId: id,
        sourcePage: "/api/admin/competitions/[id]",
        referrer: guardedRequest.headers.get("referer"),
        metadata: {
          method: guardedRequest.method,
          action: "archive",
        },
      });

      return NextResponse.json({ success: true });
    },
  );
}
