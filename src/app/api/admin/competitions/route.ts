import { createCompetitionService } from "@/server/services/competition-status-service";
import { NextResponse } from "next/server";
import { z } from "zod";

import { canAccessDashboard, hasGlobalDashboardScope, isAdminRole } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { competitionRecognitionValues } from "@/lib/competition-recognition";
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
  listCompetitions,
} from "@/server/repositories/competition-repository";

const faqSchema = z.object({
  question: z.string().trim().min(1),
  answer: z.string().trim().min(1),
});

const timelineSchema = z.object({
  label: z.string().trim().min(1),
  date: z.string().trim().min(1),
  description: z.string().trim().min(1),
});

const createSchema = z.object({
  slug: z.string().trim().min(1).optional(),
  title: z.string().trim().min(2),
  category: z.string().trim().min(1),
  competitionYear: z.number().int().min(2000).max(2100),
  recognition: z.enum(competitionRecognitionValues),
  summary: z.string().trim().min(1),
  department: z.string().trim().min(1),
  registrationMode: z.enum(["individual", "team"]),
  maxTeamSize: z.number().int().min(1).max(20),
  maxAdvisors: z.number().int().min(1).max(10).optional(),
  advisorsRequired: z.boolean().optional(),
  registrationStartAt: z.string().optional(),
  registrationEndAt: z.string().optional(),
  eventStartAt: z.string().optional(),
  eventEndAt: z.string().optional(),
  location: z.string().trim().optional(),
  coverLabel: z.string().trim().optional(),
  description: z.string().trim().optional(),
  highlights: z.array(z.string()).optional(),
  subTracks: z.array(z.string()).optional(),
  timeline: z.array(timelineSchema).optional(),
  relatedQuestions: z.array(z.string()).optional(),
  faqs: z.array(faqSchema).optional(),
  attachments: z.array(z.string()).optional(),
  officialUrl: z.string().trim().max(512).optional(),
  wechatArticleUrl: z.string().trim().max(512).optional(),
  ctaType: z.enum(["official_only", "official_plus_profile", "internal_only"]).optional(),
  ctaLabelOverride: z.string().trim().max(120).optional(),
});

function toDate(value?: string) {
  if (!value || value.trim().length === 0) return null;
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

export async function GET() {
  const sessionUser = await getSessionUser();
  if (!canAccessDashboard(sessionUser)) {
    return NextResponse.json({ message: "Forbidden." }, { status: 403 });
  }

  const competitions = await listCompetitions();
  const visible = competitions.filter(
    (item) =>
      hasGlobalDashboardScope(sessionUser) ||
      sessionUser.scopedCompetitionIds.includes(item.id),
  );

  return jsonWithPrivateNoStore({ competitions: visible });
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

        assertCanManageCompetitions({
          role: sessionUser.role,
          roles: sessionUser.roles,
          scopedCompetitionIds: sessionUser.scopedCompetitionIds,
        });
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
      const body = createSchema.parse(await guardedRequest.json());
      if (body.registrationMode === "team" && body.maxTeamSize < 2) {
        return NextResponse.json(
          { message: "团队报名比赛的每队人数不能小于 2" },
          { status: 400 },
        );
      }

      const registrationStartAt = toDate(body.registrationStartAt);
      const registrationEndAt = toDate(body.registrationEndAt);
      const eventStartAt = toDate(body.eventStartAt);
      const eventEndAt = toDate(body.eventEndAt);

      if (
        registrationStartAt &&
        registrationEndAt &&
        registrationStartAt >= registrationEndAt
      ) {
        return NextResponse.json(
          { message: "报名开始时间必须早于报名截止时间" },
          { status: 400 },
        );
      }

      if (eventStartAt && eventEndAt && eventStartAt >= eventEndAt) {
        return NextResponse.json(
          { message: "比赛开始时间必须早于比赛结束时间" },
          { status: 400 },
        );
      }

      const normalizedMaxTeamSize =
        body.registrationMode === "team" ? body.maxTeamSize : 1;
      const sanitizedDescription =
        body.description === undefined
          ? undefined
          : sanitizeRichTextHtml(body.description);
      const sanitizedTimeline =
        body.timeline?.map((item) => ({
          label: sanitizePlainText(item.label, { allowNewline: false }),
          date: sanitizePlainText(item.date, { allowNewline: false }),
          description: sanitizePlainText(item.description),
        })) ?? [];
      const sanitizedFaqs =
        body.faqs?.map((item) => ({
          question: sanitizePlainText(item.question, { allowNewline: false }),
          answer: sanitizePlainText(item.answer),
        })) ?? [];

      const competition = await createCompetitionService({
        slug:
          sanitizeOptionalText(body.slug, {
            allowNewline: false,
            emptyToNull: true,
          }) ?? undefined,
        title: sanitizePlainText(body.title, { allowNewline: false }),
        category: sanitizePlainText(body.category, { allowNewline: false }),
        competitionYear: body.competitionYear,
        recognition: body.recognition,
        summary: sanitizePlainText(body.summary, { allowNewline: false }),
        department: sanitizePlainText(body.department, { allowNewline: false }),
        registrationMode: body.registrationMode,
        maxTeamSize: normalizedMaxTeamSize,
        maxAdvisors: body.maxAdvisors ?? 2,
        advisorsRequired: body.advisorsRequired ?? false,
        registrationStartAt,
        registrationEndAt,
        eventStartAt,
        eventEndAt,
        location: sanitizeOptionalText(body.location, {
          allowNewline: false,
          emptyToNull: true,
        }),
        coverLabel: sanitizeOptionalText(body.coverLabel, {
          allowNewline: false,
          emptyToNull: true,
        }),
        description:
          sanitizedDescription === undefined
            ? undefined
            : extractPlainTextFromHtml(sanitizedDescription).length === 0
              ? null
              : sanitizedDescription,
        highlights:
          sanitizeTextArray(body.highlights, { allowNewline: false }) ?? [],
        subTracks:
          sanitizeTextArray(body.subTracks, { allowNewline: false }) ?? [],
        timeline: sanitizedTimeline,
        relatedQuestions:
          sanitizeTextArray(body.relatedQuestions, { allowNewline: false }) ?? [],
        faqs: sanitizedFaqs,
        attachments:
          sanitizeTextArray(body.attachments, { allowNewline: false }) ?? [],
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
