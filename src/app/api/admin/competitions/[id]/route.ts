import { NextResponse } from "next/server";
import { z } from "zod";

import { canAccessDashboard, isAdminRole } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { competitionRecognitionValues } from "@/lib/competition-recognition";
import { competitionStatusValues } from "@/lib/competition-status";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import {
  extractPlainTextFromHtml,
  sanitizeRichTextHtml,
} from "@/lib/security/html-sanitize";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import {
  sanitizeOptionalText,
  sanitizePlainText,
  sanitizeTextArray,
} from "@/lib/security/text-sanitize";
import { assertCanManageCompetitions } from "@/server/permissions/competition-permissions";
import {
  deleteCompetition,
  getCompetitionById,
} from "@/server/repositories/competition-repository";
import { CompetitionStatusConflictError, updateCompetitionService } from "@/server/services/competition-status-service";

const faqSchema = z.object({
  question: z.string().trim().min(1),
  answer: z.string().trim().min(1),
});

const timelineSchema = z.object({
  label: z.string().trim().min(1),
  date: z.string().trim().min(1),
  description: z.string().trim().min(1),
});

const updateSchema = z.object({
  slug: z.string().trim().min(1).optional(),
  title: z.string().trim().min(2).optional(),
  category: z.string().trim().min(1).optional(),
  competitionYear: z.number().int().min(2000).max(2100).optional(),
  recognition: z.enum(competitionRecognitionValues).optional(),
  summary: z.string().trim().min(1).optional(),
  department: z.string().trim().min(1).optional(),
  registrationMode: z.enum(["individual", "team"]).optional(),
  maxTeamSize: z.number().int().min(1).max(20).optional(),
  maxAdvisors: z.number().int().min(1).max(10).optional(),
  advisorsRequired: z.boolean().optional(),
  status: z.enum(competitionStatusValues).optional(),
  statusReason: z.string().trim().min(1).optional(),
  registrationStartAt: z.string().optional(),
  registrationEndAt: z.string().optional(),
  eventStartAt: z.string().optional(),
  eventEndAt: z.string().optional(),
  location: z.string().optional(),
  coverLabel: z.string().optional(),
  description: z.string().optional(),
  highlights: z.array(z.string()).optional(),
  subTracks: z.array(z.string()).optional(),
  timeline: z.array(timelineSchema).optional(),
  relatedQuestions: z.array(z.string()).optional(),
  faqs: z.array(faqSchema).optional(),
  attachments: z.array(z.string()).optional(),
  officialUrl: z.string().max(512).optional(),
  wechatArticleUrl: z.string().max(512).optional(),
  ctaType: z.enum(["official_only", "official_plus_profile", "internal_only"]).optional(),
  ctaLabelOverride: z.string().max(120).optional(),
});

function toDateOrUndefined(value: string | undefined) {
  if (value === undefined) return undefined;
  if (value.trim().length === 0) return null;
  const next = new Date(value);
  if (Number.isNaN(next.getTime())) {
    throw new Error(`Invalid date: ${value}`);
  }
  return next;
}

function normalizeOptionalText(value: string | undefined) {
  if (value === undefined) return undefined;
  const next = sanitizePlainText(value, { allowNewline: false });
  return next.length === 0 ? null : next;
}

function normalizeOptionalExternalUrl(
  value: string | undefined,
  fieldLabel: string,
) {
  const normalized = normalizeOptionalText(value);
  if (normalized === undefined || normalized === null) {
    return normalized;
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error(`${fieldLabel} 格式不合法`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${fieldLabel} 仅支持 http/https`);
  }

  return parsed.toString();
}

function mapCompetitionMutationError(
  error: unknown,
  fallbackMessage: string,
) {
  const databaseError = error instanceof Error ? ((error as Error & { cause?: unknown }).cause ?? error) as { code?: string; constraint?: string } : undefined;
  if (["23503", "23001"].includes(databaseError?.code ?? "") && databaseError?.constraint?.includes("official_award")) {
    return { status: 409, message: "比赛关联官方获奖来源或事实，不能删除历史。" };
  }
  if (error instanceof CompetitionStatusConflictError) {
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

function assertCompetitionScope(
  sessionUser: Awaited<ReturnType<typeof getSessionUser>>,
  competitionId: string,
) {
  assertCanManageCompetitions(
    {
      role: sessionUser.role,
      roles: sessionUser.roles,
      scopedCompetitionIds: sessionUser.scopedCompetitionIds,
    },
    competitionId,
  );
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const sessionUser = await getSessionUser();
    if (!canAccessDashboard(sessionUser)) {
      return NextResponse.json({ message: "Forbidden." }, { status: 403 });
    }

    const { id } = await params;
    const competition = await getCompetitionById(id);
    if (!competition) {
      return NextResponse.json({ message: "Competition not found." }, { status: 404 });
    }

    assertCompetitionScope(sessionUser, id);
    return jsonWithPrivateNoStore({ competition });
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

      assertCompetitionScope(sessionUser, id);

      const body = updateSchema.parse(await guardedRequest.json());
      const nextRegistrationMode = body.registrationMode ?? current.registrationMode;
      const currentMaxTeamSize =
        current.maxTeamSize ?? (current.registrationMode === "team" ? 5 : 1);
      const requestedMaxTeamSize = body.maxTeamSize ?? currentMaxTeamSize;

      if (nextRegistrationMode === "team" && requestedMaxTeamSize < 2) {
        return NextResponse.json(
          { message: "团队报名比赛的每队人数不能小于 2" },
          { status: 400 },
        );
      }

      const registrationStartAt = toDateOrUndefined(body.registrationStartAt);
      const registrationEndAt = toDateOrUndefined(body.registrationEndAt);
      const eventStartAt = toDateOrUndefined(body.eventStartAt);
      const eventEndAt = toDateOrUndefined(body.eventEndAt);
      const effectiveRegistrationStartAt =
        registrationStartAt === undefined
          ? current.registrationStartAt
          : registrationStartAt?.toISOString() ?? null;
      const effectiveRegistrationEndAt =
        registrationEndAt === undefined
          ? current.registrationEndAt
          : registrationEndAt?.toISOString() ?? null;
      const effectiveEventStartAt =
        eventStartAt === undefined
          ? current.eventStartAt
          : eventStartAt?.toISOString() ?? null;
      const effectiveEventEndAt =
        eventEndAt === undefined
          ? current.eventEndAt
          : eventEndAt?.toISOString() ?? null;

      if (
        effectiveRegistrationStartAt &&
        effectiveRegistrationEndAt &&
        new Date(effectiveRegistrationStartAt) >= new Date(effectiveRegistrationEndAt)
      ) {
        return NextResponse.json(
          { message: "报名开始时间必须早于报名截止时间" },
          { status: 400 },
        );
      }

      if (
        effectiveEventStartAt &&
        effectiveEventEndAt &&
        new Date(effectiveEventStartAt) >= new Date(effectiveEventEndAt)
      ) {
        return NextResponse.json(
          { message: "比赛开始时间必须早于比赛结束时间" },
          { status: 400 },
        );
      }

      const normalizedMaxTeamSize =
        nextRegistrationMode === "team" ? requestedMaxTeamSize : 1;
      const sanitizedDescription =
        body.description === undefined
          ? undefined
          : sanitizeRichTextHtml(body.description);
      const sanitizedTimeline = body.timeline?.map((item) => ({
        label: sanitizePlainText(item.label, { allowNewline: false }),
        date: sanitizePlainText(item.date, { allowNewline: false }),
        description: sanitizePlainText(item.description),
      }));
      const sanitizedFaqs = body.faqs?.map((item) => ({
        question: sanitizePlainText(item.question, { allowNewline: false }),
        answer: sanitizePlainText(item.answer),
      }));

      const updatePayload = {
        slug:
          sanitizeOptionalText(body.slug, {
            allowNewline: false,
            emptyToNull: true,
          }) ?? undefined,
        title:
          body.title === undefined
            ? undefined
            : sanitizePlainText(body.title, { allowNewline: false }),
        category:
          body.category === undefined
            ? undefined
            : sanitizePlainText(body.category, { allowNewline: false }),
        competitionYear: body.competitionYear,
        recognition: body.recognition,
        summary:
          body.summary === undefined
            ? undefined
            : sanitizePlainText(body.summary, { allowNewline: false }),
        department:
          body.department === undefined
            ? undefined
            : sanitizePlainText(body.department, { allowNewline: false }),
        registrationMode: body.registrationMode,
        maxTeamSize:
          body.maxTeamSize !== undefined || body.registrationMode !== undefined
            ? normalizedMaxTeamSize
            : undefined,
        maxAdvisors: body.maxAdvisors,
        advisorsRequired: body.advisorsRequired,
        registrationStartAt,
        registrationEndAt,
        eventStartAt,
        eventEndAt,
        location: normalizeOptionalText(body.location),
        coverLabel: normalizeOptionalText(body.coverLabel),
        description:
          sanitizedDescription === undefined
            ? undefined
            : extractPlainTextFromHtml(sanitizedDescription).length === 0
              ? null
              : sanitizedDescription,
        highlights:
          body.highlights === undefined
            ? undefined
            : sanitizeTextArray(body.highlights, { allowNewline: false }),
        subTracks:
          body.subTracks === undefined
            ? undefined
            : sanitizeTextArray(body.subTracks, { allowNewline: false }),
        timeline: sanitizedTimeline,
        relatedQuestions:
          body.relatedQuestions === undefined
            ? undefined
            : sanitizeTextArray(body.relatedQuestions, { allowNewline: false }),
        faqs: sanitizedFaqs,
        attachments:
          body.attachments === undefined
            ? undefined
            : sanitizeTextArray(body.attachments, { allowNewline: false }),
        officialUrl: normalizeOptionalExternalUrl(body.officialUrl, "官网链接"),
        wechatArticleUrl: normalizeOptionalExternalUrl(
          body.wechatArticleUrl,
          "微信公众号文章链接",
        ),
        ctaType: body.ctaType,
        ctaLabelOverride: sanitizeOptionalText(body.ctaLabelOverride, {
          allowNewline: false,
          emptyToNull: true,
        }),
      };

      const refreshed = await updateCompetitionService({
        competitionId: id, changes: updatePayload, toStatus: body.status,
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
      assertCompetitionScope(sessionUser, id);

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
