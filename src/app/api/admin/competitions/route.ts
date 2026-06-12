import { NextResponse } from "next/server";
import { z } from "zod";

import {
  canAccessDashboard,
  hasGlobalDashboardScope,
  isAdminRole,
} from "@/lib/auth/authorization";
import { competitionRecognitionValues } from "@/lib/competition-recognition";
import { competitionStatusValues } from "@/lib/competition-status";
import { getSessionUser } from "@/lib/auth/session";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import {
  extractPlainTextFromHtml,
  sanitizeRichTextHtml,
} from "@/lib/security/html-sanitize";
import {
  sanitizeOptionalText,
  sanitizePlainText,
  sanitizeTextArray,
} from "@/lib/security/text-sanitize";
import { assertCanManageCompetitions } from "@/server/permissions/competition-permissions";
import {
  createCompetition,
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
  status: z.enum(competitionStatusValues).optional(),
  registrationStartAt: z.string().optional(),
  registrationEndAt: z.string().optional(),
  eventStartAt: z.string().optional(),
  eventEndAt: z.string().optional(),
  location: z.string().trim().optional(),
  coverLabel: z.string().trim().optional(),
  description: z.string().trim().optional(),
  highlights: z.array(z.string()).optional(),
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

export async function GET() {
  const sessionUser = await getSessionUser();
  if (!canAccessDashboard(sessionUser)) {
    return NextResponse.json({ message: "Forbidden." }, { status: 403 });
  }

  const competitions = await listCompetitions();
  const visible = competitions.filter(
    (item) =>
      item.status !== "archived" &&
      (hasGlobalDashboardScope(sessionUser) ||
        sessionUser.scopedCompetitionIds.includes(item.id)),
  );

  return NextResponse.json({ competitions: visible });
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!isAdminRole(sessionUser)) {
      return NextResponse.json({ message: "Forbidden." }, { status: 403 });
    }

    assertCanManageCompetitions({
      role: sessionUser.role,
      scopedCompetitionIds: sessionUser.scopedCompetitionIds,
    });

    const body = createSchema.parse(await request.json());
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

    if (registrationStartAt && registrationEndAt && registrationStartAt >= registrationEndAt) {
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

    const competition = await createCompetition({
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
      status: body.status,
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
    });

    return NextResponse.json({ competition }, { status: 201 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to create competition.";
    return NextResponse.json({ message }, { status: 400 });
  }
}
