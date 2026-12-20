import { z } from "zod";

import { competitionRecognitionValues } from "@/lib/competition-recognition";
import { competitionStatusValues } from "@/lib/competition-status";
import { extractPlainTextFromHtml, sanitizeRichTextHtml } from "@/lib/security/html-sanitize";
import { sanitizeOptionalText, sanitizePlainText, sanitizeTextArray } from "@/lib/security/text-sanitize";
import type { Competition, RegistrationMode } from "@/lib/types";

const oneLine = { allowNewline: false };
const nullableLine = { ...oneLine, emptyToNull: true };
const nonempty = z.string().trim().min(1);
const cleanLine = (value: string) => sanitizePlainText(value, oneLine);

const competitionFields = z.object({
  slug: nonempty.optional(),
  title: z.string().trim().min(2).transform(cleanLine),
  category: nonempty.transform(cleanLine),
  competitionYear: z.number().int().min(2000).max(2100),
  recognition: z.enum(competitionRecognitionValues),
  summary: nonempty.transform(cleanLine),
  department: nonempty.transform(cleanLine),
  registrationMode: z.enum(["individual", "team"]),
  maxTeamSize: z.number().int().min(1).max(20),
  minTeamSize: z.number().int().min(1).max(20).optional(),
  maxAdvisors: z.number().int().min(1).max(10).optional(),
  advisorsRequired: z.boolean().optional(),
});

function contentFields(text: z.ZodString) {
  const strings = z.array(z.string()).optional();
  return {
    registrationStartAt: z.string().optional(),
    registrationEndAt: z.string().optional(),
    eventStartAt: z.string().optional(),
    eventEndAt: z.string().optional(),
    location: text.optional(),
    coverLabel: text.optional(),
    description: text.optional(),
    highlights: strings,
    subTracks: strings,
    timeline: z.array(z.object({ label: nonempty, date: nonempty, description: nonempty })).optional(),
    relatedQuestions: strings,
    faqs: z.array(z.object({ question: nonempty, answer: nonempty })).optional(),
    attachments: strings,
    officialUrl: text.max(512).optional(),
    wechatArticleUrl: text.max(512).optional(),
    ctaType: z.enum(["official_only", "official_plus_profile", "internal_only"]).optional(),
    ctaLabelOverride: text.max(120).optional(),
  };
}

// Creation trims optional text before length checks. Editing measures the supplied text.
export const createCompetitionSchema = competitionFields.extend(contentFields(z.string().trim()));
export const updateCompetitionSchema = competitionFields.partial().extend({
  status: z.enum(competitionStatusValues).optional(),
  statusReason: nonempty.optional(),
  registrationHistory: z.strictObject({
    reopen: z.strictObject({ commandId: z.uuid(), reason: nonempty.max(500).transform(cleanLine) }).optional(),
    publicationCorrection: z.strictObject({
      occurredAt: z.iso.datetime({ offset: true }), reason: nonempty.max(500).transform(cleanLine),
      evidence: nonempty.max(1000).transform(cleanLine), supersedesId: z.uuid().optional(),
    }).optional(),
  }).optional(),
  ...contentFields(z.string()),
});

type CompetitionEdit = z.infer<typeof updateCompetitionSchema>;

export function competitionSchedule(
  body: CompetitionEdit,
  mode: RegistrationMode,
  size: number,
  current?: Competition,
  minSize?: number,
) {
  if (mode === "team" && size < 2) {
    return { error: "团队报名比赛的每队人数不能小于 2" };
  }
  const minTeam = minSize ?? 2;
  if (mode === "team" && (minTeam < 1 || minTeam > size)) {
    return { error: "最少人数必须在 1 到最大人数之间" };
  }

  function parseDate(value: string | undefined) {
    if (value === undefined) return current ? undefined : null;
    if (!value.trim()) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error(`Invalid date: ${value}`);
    return date;
  }
  const dates = {
    registrationStartAt: parseDate(body.registrationStartAt),
    registrationEndAt: parseDate(body.registrationEndAt),
    eventStartAt: parseDate(body.eventStartAt),
    eventEndAt: parseDate(body.eventEndAt),
  };
  function invalidRange(startKey: keyof typeof dates, endKey: keyof typeof dates) {
    const start = dates[startKey] === undefined ? current?.[startKey] : dates[startKey];
    const end = dates[endKey] === undefined ? current?.[endKey] : dates[endKey];
    return start && end && new Date(start) >= new Date(end);
  }
  if (invalidRange("registrationStartAt", "registrationEndAt")) {
    return { error: "报名开始时间必须早于报名截止时间" };
  }
  if (invalidRange("eventStartAt", "eventEndAt")) {
    return { error: "比赛开始时间必须早于比赛结束时间" };
  }
  return { dates, maxTeamSize: mode === "team" ? size : 1, minTeamSize: mode === "team" ? minTeam : 1 };
}

function externalUrl(value: string | undefined, label: string) {
  const text = sanitizeOptionalText(value, nullableLine);
  if (text == null) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`${label} 格式不合法`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${label} 仅支持 http/https`);
  }
  return url.toString();
}

export function competitionContent(body: CompetitionEdit) {
  const html = body.description === undefined ? undefined : sanitizeRichTextHtml(body.description);
  return {
    slug: sanitizeOptionalText(body.slug, nullableLine) ?? undefined,
    location: sanitizeOptionalText(body.location, nullableLine),
    coverLabel: sanitizeOptionalText(body.coverLabel, nullableLine),
    description: html === undefined || extractPlainTextFromHtml(html).length > 0 ? html : null,
    highlights: sanitizeTextArray(body.highlights, oneLine),
    subTracks: sanitizeTextArray(body.subTracks, oneLine),
    timeline: body.timeline?.map(item => ({
      label: cleanLine(item.label),
      date: cleanLine(item.date),
      description: sanitizePlainText(item.description),
    })),
    relatedQuestions: sanitizeTextArray(body.relatedQuestions, oneLine),
    faqs: body.faqs?.map(item => ({ question: cleanLine(item.question), answer: sanitizePlainText(item.answer) })),
    attachments: sanitizeTextArray(body.attachments, oneLine),
    officialUrl: externalUrl(body.officialUrl, "官网链接"),
    wechatArticleUrl: externalUrl(body.wechatArticleUrl, "微信公众号文章链接"),
    ctaType: body.ctaType,
    ctaLabelOverride: sanitizeOptionalText(body.ctaLabelOverride, nullableLine),
  };
}
