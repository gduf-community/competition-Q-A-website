import { and, asc, count, desc, eq, gt, gte, ilike, inArray, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { makeSearchProjection, searchScoreSQL, searchCandidatesSQL, SearchServiceError, withPublicSearch, searchDeadline, assertRegexDataBudget } from "@/lib/server/search-sql";
import { matchSearchText, scoreSearchItem, searchInMemory, type SearchQuery, type SearchField } from "@/lib/search";
import { recordCompetitionRegistrationHistory } from "./competition-registration-history";
import { competitionStatusValues } from "@/lib/competition-status";
import { toPublicCompetitionSummary, type PublicCompetitionSummary } from "@/lib/contracts/public-portal";

import { getDb, type Database } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import type { Competition, RegistrationMode } from "@/lib/types";
import { competitions as mockCompetitions } from "@/lib/mock-data";
import {
  competitionAttachments,
  competitionFaqs,
  competitions as competitionsTable,
  registrationForms,
} from "@/lib/db/schema";
import type { CompetitionRecognition } from "@/lib/types";
import {
  normalizePublicAttachmentStorageKey,
} from "@/lib/contracts/public-attachment";
import {
  resolveRichTextContent,
  type StoredRichTextContent,
} from "@/lib/storage/rich-text";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function resolveSortTimestamp(value: string | null | undefined, fallback = Number.MAX_SAFE_INTEGER) {
  if (!value) return fallback;
  const timestamp = new Date(value).getTime();
  return Number.isNaN(timestamp) ? fallback : timestamp;
}

function compareCompetitionByRecent(
  a: Pick<Competition, "registrationStartAt" | "eventStartAt" | "title">,
  b: Pick<Competition, "registrationStartAt" | "eventStartAt" | "title">,
  missingTimestamp = Number.MAX_SAFE_INTEGER,
) {
  const aRegistration = resolveSortTimestamp(a.registrationStartAt, missingTimestamp);
  const bRegistration = resolveSortTimestamp(b.registrationStartAt, missingTimestamp);
  if (aRegistration !== bRegistration) {
    return bRegistration - aRegistration;
  }

  const aEvent = resolveSortTimestamp(a.eventStartAt, missingTimestamp);
  const bEvent = resolveSortTimestamp(b.eventStartAt, missingTimestamp);
  if (aEvent !== bEvent) {
    return bEvent - aEvent;
  }

  return a.title.localeCompare(b.title, "zh-CN");
}

function slugify(input: string) {
  const normalized = input.trim().toLowerCase();
  return normalized
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function parseAttachmentInput(value: string, competitionId: string) {
  const [rawName, rawStorageKey] = value.split("|||");
  const name = rawName.trim();
  const rawKey = rawKeyValue(rawStorageKey);
  const attachmentId = rawKey.startsWith("id:") ? rawKey.slice(3) : undefined;
  const storageKey = rawKey && !attachmentId
    ? normalizePublicAttachmentStorageKey(rawKey, competitionId)
    : null;
  return {
    name,
    rawStorageKey: rawKey,
    storageKey: storageKey ?? "",
    ...(attachmentId ? { attachmentId } : {}),
  };
}

function rawKeyValue(value: string | undefined) {
  return value?.trim() ?? "";
}

function normalizeMaxTeamSize(value: number) {
  if (!Number.isFinite(value)) return 1;
  return Math.min(20, Math.max(1, Math.trunc(value)));
}

type CompetitionRow = typeof competitionsTable.$inferSelect;

interface BuildCompetitionOptions {
  row: CompetitionRow;
  faqs: Array<{ question: string; answer: string }>;
  attachments: string[];
  descriptionHtml: string;
}

function buildCompetition({
  row,
  faqs,
  attachments,
  descriptionHtml,
}: BuildCompetitionOptions): Competition {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    competitionYear: row.competitionYear,
    recognition: row.recognition,
    status: row.status,
    summary: row.summary,
    department: row.department,
    registrationMode:
      row.registrationMode === "both" ? "team" : row.registrationMode,
    maxTeamSize: row.maxTeamSize,
    minTeamSize: row.minTeamSize ?? 2,
    maxAdvisors: row.maxAdvisors ?? 2,
    advisorsRequired: row.advisorsRequired ?? false,
    registrationStartAt: row.registrationStartAt?.toISOString() ?? null,
    registrationEndAt: row.registrationEndAt?.toISOString() ?? null,
    eventStartAt: row.eventStartAt?.toISOString() ?? null,
    eventEndAt: row.eventEndAt?.toISOString() ?? null,
    location: row.location ?? "TBD",
    coverLabel: row.coverLabel ?? "Competition",
    description: descriptionHtml,
    highlights: row.highlightsJson ?? [],
    subTracks: row.subTracksJson ?? [],
    timeline: row.timelineJson ?? [],
    faqs,
    attachments,
    relatedQuestions: row.relatedQuestionsJson ?? [],
    officialUrl: row.officialUrl ?? null,
    wechatArticleUrl: row.wechatArticleUrl ?? null,
    ctaType: row.ctaType ?? "internal_only",
    ctaLabelOverride: row.ctaLabelOverride ?? null,
  };
}

export interface CompetitionWriteInput {
  slug?: string;
  title: string;
  category: string;
  competitionYear: number;
  recognition: CompetitionRecognition;
  summary: string;
  department: string;
  registrationMode: RegistrationMode;
  maxTeamSize: number;
  minTeamSize?: number;
  maxAdvisors?: number;
  advisorsRequired?: boolean;
  registrationStartAt?: Date | null;
  registrationEndAt?: Date | null;
  eventStartAt?: Date | null;
  eventEndAt?: Date | null;
  location?: string | null;
  coverLabel?: string | null;
  description?: string | null;
  highlights?: string[];
  subTracks?: string[];
  timeline?: Array<{ label: string; date: string; description: string }>;
  relatedQuestions?: string[];
  faqs?: Array<{ question: string; answer: string }>;
  attachments?: string[];
  officialUrl?: string | null;
  wechatArticleUrl?: string | null;
  ctaType?: "official_only" | "official_plus_profile" | "internal_only";
  ctaLabelOverride?: string | null;
  createdBy?: string;
}

export type CompetitionUpdateInput = Partial<CompetitionWriteInput>;
type StoredCompetitionInput = Omit<CompetitionWriteInput, "description"> & { description?: Pick<StoredRichTextContent, "plainText" | "storageKey"> };
export type CompetitionTransaction = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

function assertDbConfigured() {
  if (isDemoDataEnabled()) {
    throw new Error(
      "Database is not configured. Write operations are disabled.",
    );
  }
}

async function listFaqRows(db: Database, competitionId: string) {
  return db
    .select({
      question: competitionFaqs.question,
      answer: competitionFaqs.answer,
    })
    .from(competitionFaqs)
    .where(eq(competitionFaqs.competitionId, competitionId))
    .orderBy(asc(competitionFaqs.displayOrder), asc(competitionFaqs.createdAt));
}

async function listAttachmentRows(db: Database, competitionId: string) {
  return db
    .select({
      name: competitionAttachments.name,
    })
    .from(competitionAttachments)
    .where(eq(competitionAttachments.competitionId, competitionId))
    .orderBy(desc(competitionAttachments.createdAt));
}

/** Admin editor needs stable identity and visibility; never expose this on public routes. */
export async function listAdminCompetitionAttachments(competitionId: string) {
  if (isDemoDataEnabled() || !UUID_PATTERN.test(competitionId.trim())) return [];
  return getDb()
    .select({
      id: competitionAttachments.id,
      name: competitionAttachments.name,
      storageKey: competitionAttachments.storageKey,
      visibility: competitionAttachments.visibility,
    })
    .from(competitionAttachments)
    .where(eq(competitionAttachments.competitionId, competitionId))
    .orderBy(desc(competitionAttachments.createdAt));
}

export interface PublicCompetitionAttachmentRow {
  id: string;
  name: string;
  storageKey: string;
  mimeType: string | null;
  sizeBytes: number | null;
}

/** Public metadata only; storageKey stays server-side and is never put in the DTO. */
export async function listPublicCompetitionAttachments(
  competitionId: string,
): Promise<PublicCompetitionAttachmentRow[]> {
  if (isDemoDataEnabled() || !UUID_PATTERN.test(competitionId.trim())) return [];
  const rows = await getDb()
    .select({
      id: competitionAttachments.id,
      name: competitionAttachments.name,
      storageKey: competitionAttachments.storageKey,
      mimeType: competitionAttachments.mimeType,
      sizeBytes: competitionAttachments.sizeBytes,
    })
    .from(competitionAttachments)
    .where(
      and(
        eq(competitionAttachments.competitionId, competitionId),
        eq(competitionAttachments.visibility, "public"),
      ),
    )
    .orderBy(desc(competitionAttachments.createdAt));

  return rows.flatMap((row) => {
    const storageKey = normalizePublicAttachmentStorageKey(row.storageKey, competitionId);
    return storageKey ? [{ ...row, storageKey }] : [];
  });
}

export async function getPublicCompetitionAttachment(
  competitionId: string,
  attachmentId: string,
): Promise<PublicCompetitionAttachmentRow | null> {
  if (
    isDemoDataEnabled() ||
    !UUID_PATTERN.test(competitionId.trim()) ||
    !UUID_PATTERN.test(attachmentId.trim())
  ) {
    return null;
  }
  const rows = await getDb()
    .select({
      id: competitionAttachments.id,
      name: competitionAttachments.name,
      storageKey: competitionAttachments.storageKey,
      mimeType: competitionAttachments.mimeType,
      sizeBytes: competitionAttachments.sizeBytes,
    })
    .from(competitionAttachments)
    .innerJoin(
      competitionsTable,
      eq(competitionsTable.id, competitionAttachments.competitionId),
    )
    .where(
      and(
        eq(competitionAttachments.id, attachmentId),
        eq(competitionAttachments.competitionId, competitionId),
        eq(competitionAttachments.visibility, "public"),
        notInArray(competitionsTable.status, ["draft", "archived"]),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const storageKey = normalizePublicAttachmentStorageKey(row.storageKey, competitionId);
  return storageKey ? { ...row, storageKey } : null;
}

async function resolveCompetitionDescription(row: CompetitionRow) {
  return resolveRichTextContent({
      entityType: "competition", entityId: row.id,
    storageKey: row.descriptionStorageKey,
    fallbackPlainText: row.description ?? row.summary,
  });
}

export interface PublicCompetitionQuery {
  keyword?: string;
  status?: Competition["status"];
  year?: number;
  limit?: number;
  offset?: number;
  sort?: "recent" | "featured" | "registration";
}

const publicCompetitionColumns = {
  id: competitionsTable.id, title: competitionsTable.title,
  category: competitionsTable.category, competitionYear: competitionsTable.competitionYear,
  recognition: competitionsTable.recognition, status: competitionsTable.status,
  summary: competitionsTable.summary, department: competitionsTable.department,
  registrationMode: competitionsTable.registrationMode,
  maxTeamSize: competitionsTable.maxTeamSize, maxAdvisors: competitionsTable.maxAdvisors,
  registrationStartAt: competitionsTable.registrationStartAt,
  registrationEndAt: competitionsTable.registrationEndAt,
  eventStartAt: competitionsTable.eventStartAt, eventEndAt: competitionsTable.eventEndAt,
  officialUrl: competitionsTable.officialUrl, wechatArticleUrl: competitionsTable.wechatArticleUrl,
  ctaType: competitionsTable.ctaType, ctaLabelOverride: competitionsTable.ctaLabelOverride,
};

const competitionSearchFields: readonly SearchField<PublicCompetitionSummary>[] = [
  { key: "title", weight: 10, text: item => item.title },
  { key: "category", weight: 5, text: item => item.category },
  { key: "department", weight: 3, text: item => item.department },
];

export async function searchPublicCompetitions(query: SearchQuery, filters: { year?: number; status?: Competition["status"]; defaultYear?: "latest" } = {}) {
  if (isDemoDataEnabled()) {
    const years = await listPublicCompetitionYears();
    const resolvedYear = filters.year ?? (filters.defaultYear === "latest" ? years[0]?.year : undefined);
    const items = mockCompetitions.filter(item => item.status !== "draft" && item.status !== "archived" &&
      (resolvedYear === undefined || resolvedYear === item.competitionYear) && (!filters.status || filters.status === item.status))
      .map(toPublicCompetitionSummary);
    return { ...searchInMemory({ kind: "complete", items }, query, { fields: competitionSearchFields, id: item => item.id,
      compare: (a, b) => resolveSortTimestamp(a.registrationStartAt) - resolveSortTimestamp(b.registrationStartAt) }),
      years, filters: { ...filters, year: resolvedYear }, resolvedYear: resolvedYear ?? null };
  }
  return withPublicSearch(query, () => getDb().transaction(async tx => {
    const deadline = searchDeadline(tx, query);
    await deadline();
    const years = await tx.select({ year: competitionsTable.competitionYear, total: count() }).from(competitionsTable)
      .where(publicCompetitionWhere({})).groupBy(competitionsTable.competitionYear).orderBy(desc(competitionsTable.competitionYear));
    const resolvedYear = filters.year ?? (filters.defaultYear === "latest" ? years[0]?.year : undefined);
    const base = publicCompetitionWhere({ ...filters, year: resolvedYear })!;
    await assertRegexDataBudget(tx, query, sql`${competitionsTable}`, base, [sql`${competitionsTable.title}`, sql`${competitionsTable.category}`, sql`${competitionsTable.department}`]);
    if (query.q) {
      const [missing] = await tx.select({ total: count() }).from(competitionsTable).where(and(base, sql`${competitionsTable.searchText} IS NULL`));
      if (missing.total) throw new SearchServiceError("SEARCH_NOT_READY", "搜索数据尚未完成回填，请稍后重试。");
    }
    const score = searchScoreSQL(sql`${competitionsTable.searchText}`, query, competitionSearchFields);
    const where = and(base, query.q ? searchCandidatesSQL(sql`${competitionsTable.searchText}`, query, competitionSearchFields) : undefined);
    await deadline();
    const [totalRow] = await tx.select({ total: count() }).from(competitionsTable).where(where);
    await deadline();
    const rows = await tx.select(publicCompetitionColumns).from(competitionsTable).where(where)
      .orderBy(sql`${score} DESC`, sql`${competitionsTable.registrationStartAt} ASC NULLS LAST`, asc(competitionsTable.id))
      .limit(query.pageSize).offset((query.page - 1) * query.pageSize);
    await deadline();
    const items = rows.map(row => {
      const item: PublicCompetitionSummary = { ...row, registrationMode: row.registrationMode === "both" ? "team" : row.registrationMode,
        maxAdvisors: row.maxAdvisors ?? 2, registrationStartAt: row.registrationStartAt?.toISOString() ?? null,
        registrationEndAt: row.registrationEndAt?.toISOString() ?? null, eventStartAt: row.eventStartAt?.toISOString() ?? null,
        eventEndAt: row.eventEndAt?.toISOString() ?? null };
      return scoreSearchItem(item, query, competitionSearchFields);
    });
    return { items, total: totalRow.total, query, years, filters: { ...filters, year: resolvedYear }, resolvedYear: resolvedYear ?? null };
  }, { isolationLevel: "repeatable read", accessMode: "read only" }));
}

function publicCompetitionWhere(query: PublicCompetitionQuery) {
  const keyword = query.keyword;
  const now = sql`CURRENT_TIMESTAMP`;
  return and(
    notInArray(competitionsTable.status, ["draft", "archived"]),
    // Filter before LIMIT/OFFSET; stale status labels must not consume homepage slots.
    query.sort === "featured" ? and(
      inArray(competitionsTable.status, ["registration_open", "previous_recording", "upcoming", "in_progress"]),
      or(isNull(competitionsTable.eventEndAt), gt(competitionsTable.eventEndAt, now)),
      or(eq(competitionsTable.status, "in_progress"), isNull(competitionsTable.registrationEndAt), gt(competitionsTable.registrationEndAt, now)),
    ) : undefined,
    query.status ? eq(competitionsTable.status, query.status) : undefined,
    query.year !== undefined ? eq(competitionsTable.competitionYear, query.year) : undefined,
    keyword ? or(...[competitionsTable.title, competitionsTable.category, competitionsTable.department]
      .map(column => ilike(column, `%${keyword.replace(/[\\%_]/g, "\\$&")}%`))) : undefined,
  );
}

// Calendar months follow the campus time zone, independent of the server's TZ.
export async function listPublicCalendar(month: string) {
  const start = new Date(month + "-01T00:00:00+08:00");
  const [year, number] = month.split("-").map(Number);
  const end = new Date(Date.UTC(year, number, 1, -8));
  const { id, title, registrationStartAt, registrationEndAt, eventStartAt, eventEndAt } = competitionsTable;
  const dates = { registrationStartAt, registrationEndAt, eventStartAt, eventEndAt };
  const rows = isDemoDataEnabled() ? filterDemoSummaries({}) : await getDb()
    .select({ id, title, ...dates }).from(competitionsTable)
    .where(and(publicCompetitionWhere({}), or(...Object.values(dates).map(date =>
      and(gte(date, start), lt(date, end)))))).limit(1001);
  // Never render a partial month as a complete schedule.
  if (rows.length > 1000) throw new Error("Calendar month exceeds the competition limit.");
  const events = [];
  for (const row of rows) {
    for (const kind of Object.keys(dates) as (keyof typeof dates)[]) {
      const value = row[kind];
      if (!value) continue;
      const at = new Date(value);
      if (at >= start && at < end) events.push({ id: row.id, title: row.title, kind, at: at.toISOString() });
    }
  }
  return events.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

function boundedPublicQuery(query: PublicCompetitionQuery) {
  if ((query.limit !== undefined && (!Number.isInteger(query.limit) || query.limit < 1)) ||
    (query.offset !== undefined && (!Number.isInteger(query.offset) || query.offset < 0))) {
    throw new Error("Invalid public competition pagination.");
  }
  return { ...query, limit: Math.min(query.limit ?? 100, 100), offset: query.offset ?? 0 };
}

const FEATURED_STATUS_ORDER: Record<Competition["status"], number> = {
  registration_open: 0, previous_recording: 1, upcoming: 2,
  in_progress: 3, finished: 4, archived: 5, draft: 6,
};

function filterDemoSummaries(query: PublicCompetitionQuery) {
  const now = Date.now();
  return [...mockCompetitions].filter(competition =>
    competition.status !== "draft" && competition.status !== "archived" &&
    (query.sort !== "featured" || (
      FEATURED_STATUS_ORDER[competition.status] < FEATURED_STATUS_ORDER.finished &&
      (!competition.eventEndAt || Date.parse(competition.eventEndAt) > now) &&
      (competition.status === "in_progress" || !competition.registrationEndAt || Date.parse(competition.registrationEndAt) > now)
    )) &&
    (!query.status || competition.status === query.status) &&
    (query.year === undefined || competition.competitionYear === query.year) &&
    (!query.keyword || [competition.title, competition.category, competition.department]
      .some(value => value.toLowerCase().includes(query.keyword!.toLowerCase()))))
    .sort(query.sort === "registration" ? (left, right) =>
      (left.registrationStartAt ? new Date(left.registrationStartAt).getTime() : Number.MAX_SAFE_INTEGER) - (right.registrationStartAt ? new Date(right.registrationStartAt).getTime() : Number.MAX_SAFE_INTEGER) || left.title.localeCompare(right.title, "zh-CN") : query.sort === "featured" ? (left, right) =>
      FEATURED_STATUS_ORDER[left.status] - FEATURED_STATUS_ORDER[right.status] ||
      compareCompetitionByRecent(left, right, Number.MIN_SAFE_INTEGER) : compareCompetitionByRecent);
}

/** Public projection is bounded in SQL. No rich text, FAQ, attachments or private rows. */
export async function listPublicCompetitionSummaries(input: PublicCompetitionQuery = {}): Promise<PublicCompetitionSummary[]> {
  const query = boundedPublicQuery(input);
  if (isDemoDataEnabled()) {
    return filterDemoSummaries(query).slice(query.offset, query.offset + query.limit)
      .map(toPublicCompetitionSummary);
  }
  const rows = await getDb().select(publicCompetitionColumns).from(competitionsTable)
    .where(publicCompetitionWhere(query))
    .orderBy(...(query.sort === "registration" ? [
      asc(competitionsTable.registrationStartAt), sql`${competitionsTable.title} COLLATE "zh-Hans-CN-x-icu"`, asc(competitionsTable.id),
    ] : query.sort === "featured" ? [
      sql`CASE ${competitionsTable.status} WHEN 'registration_open' THEN 0 WHEN 'previous_recording' THEN 1
        WHEN 'upcoming' THEN 2 WHEN 'in_progress' THEN 3 WHEN 'finished' THEN 4 ELSE 5 END`,
      sql`${competitionsTable.registrationStartAt} DESC NULLS LAST`, sql`${competitionsTable.eventStartAt} DESC NULLS LAST`,
      desc(competitionsTable.createdAt), sql`${competitionsTable.title} COLLATE "zh-Hans-CN-x-icu"`, asc(competitionsTable.id),
    ] : [desc(competitionsTable.registrationStartAt), desc(competitionsTable.eventStartAt),
      desc(competitionsTable.createdAt), asc(competitionsTable.id)]))
    .limit(query.limit).offset(query.offset);
  return rows.map(row => ({
    ...row, registrationMode: row.registrationMode === "both" ? "team" : row.registrationMode,
    maxAdvisors: row.maxAdvisors ?? 2,
    registrationStartAt: row.registrationStartAt?.toISOString() ?? null,
    registrationEndAt: row.registrationEndAt?.toISOString() ?? null,
    eventStartAt: row.eventStartAt?.toISOString() ?? null,
    eventEndAt: row.eventEndAt?.toISOString() ?? null,
  }));
}

export async function countPublicCompetitions(query: PublicCompetitionQuery = {}) {
  if (isDemoDataEnabled()) return filterDemoSummaries(query).length;
  const [row] = await getDb().select({ total: count() }).from(competitionsTable)
    .where(publicCompetitionWhere(query));
  return row.total;
}

/** Year navigation contains aggregates only, never the full competition rows. */
export async function listPublicCompetitionYears() {
  if (isDemoDataEnabled()) {
    const counts = new Map<number, number>();
    for (const row of filterDemoSummaries({})) counts.set(row.competitionYear, (counts.get(row.competitionYear) ?? 0) + 1);
    return [...counts].sort(([a], [b]) => b - a).map(([year, total]) => ({ year, total }));
  }
  return getDb().select({ year: competitionsTable.competitionYear, total: count() })
    .from(competitionsTable).where(publicCompetitionWhere({}))
    .groupBy(competitionsTable.competitionYear).orderBy(desc(competitionsTable.competitionYear));
}

// Internal consumers retain the full detail contract, including hidden records.
/** Selectors need authorized identities, never descriptions, FAQs or attachments. */
export async function listCompetitionOptions(competitionIds: string[] | null) {
  if (isDemoDataEnabled()) return [...mockCompetitions].sort(compareCompetitionByRecent)
    .filter(item => competitionIds === null || competitionIds.includes(item.id)).map(({ id, title }) => ({ id, title }));
  return getDb().select({ id: competitionsTable.id, title: competitionsTable.title }).from(competitionsTable)
    .where(competitionIds === null ? undefined : competitionIds.length ? inArray(competitionsTable.id, competitionIds) : sql`false`)
    .orderBy(desc(competitionsTable.registrationStartAt), desc(competitionsTable.eventStartAt), desc(competitionsTable.createdAt), desc(competitionsTable.id));
}

export async function listAdminCompetitionPage(competitionIds: string[] | null, query: SearchQuery) {
  if (isDemoDataEnabled()) {
    const rows = [...mockCompetitions].sort(compareCompetitionByRecent).filter(item => (competitionIds === null || competitionIds.includes(item.id)) &&
      (!query.q || [item.title, item.department, item.status, item.recognition].some(value => matchSearchText(value, query) > 0)));
    return { competitions: rows.slice((query.page - 1) * query.pageSize, query.page * query.pageSize).map(toPublicCompetitionSummary), total: rows.length, page: query.page, pageSize: query.pageSize };
  }
  return getDb().transaction(async tx => {
    const scope = competitionIds === null ? undefined : competitionIds.length ? inArray(competitionsTable.id, competitionIds) : sql`false`;
    const fallbackIds: string[] = [];
    if (query.q) {
      let cursor: string | undefined;
      for (;;) {
        // Existing source-change guards invalidate stale projections to NULL.
        // Preserve admin availability using only minimal fields for those rows.
        const missing = await tx.select({ id: competitionsTable.id, title: competitionsTable.title,
          department: competitionsTable.department, status: competitionsTable.status, recognition: competitionsTable.recognition })
          .from(competitionsTable).where(and(scope, sql`${competitionsTable.searchText} is null`, cursor ? gt(competitionsTable.id, cursor) : undefined))
          .orderBy(asc(competitionsTable.id)).limit(250);
        for (const row of missing) if ([row.title, row.department, row.status, row.recognition].some(value => matchSearchText(value, query) > 0)) fallbackIds.push(row.id);
        if (missing.length < 250) break;
        cursor = missing[missing.length - 1].id;
      }
    }
    const statuses = competitionStatusValues.filter(value => matchSearchText(value, query) > 0);
    const recognitions = (["school_listed", "national_listed", "school_and_national", "unlisted"] as const).filter(value => matchSearchText(value, query) > 0);
    // The previous table searched these accessor values, including any-token
    // fuzzy hits. Category was a title-cell decoration, never a search accessor.
    const predicate = and(scope, query.q ? or(
      searchCandidatesSQL(sql`${competitionsTable.searchText}`, query, [{ key: "title", weight: 1 }, { key: "department", weight: 1 }]),
      statuses.length ? inArray(competitionsTable.status, statuses) : undefined,
      recognitions.length ? inArray(competitionsTable.recognition, recognitions) : undefined,
      fallbackIds.length ? sql`${competitionsTable.id} in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(fallbackIds)}::jsonb) as value)` : undefined,
    ) : undefined);
    const [total] = await tx.select({ value: count() }).from(competitionsTable).where(predicate);
    const rows = await tx.select(publicCompetitionColumns).from(competitionsTable).where(predicate)
      .orderBy(desc(competitionsTable.registrationStartAt), desc(competitionsTable.eventStartAt), desc(competitionsTable.createdAt), desc(competitionsTable.id))
      .limit(query.pageSize).offset((query.page - 1) * query.pageSize);
    return { competitions: rows.map(row => ({ ...row, registrationMode: row.registrationMode === "both" ? "team" as const : row.registrationMode,
      maxAdvisors: row.maxAdvisors ?? 2, registrationStartAt: row.registrationStartAt?.toISOString() ?? null,
      registrationEndAt: row.registrationEndAt?.toISOString() ?? null, eventStartAt: row.eventStartAt?.toISOString() ?? null,
      eventEndAt: row.eventEndAt?.toISOString() ?? null })), total: total.value, page: query.page, pageSize: query.pageSize };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function listCompetitionSchedules(competitionIds: string[] | null) {
  if (isDemoDataEnabled()) return mockCompetitions.filter(item => competitionIds === null || competitionIds.includes(item.id))
    .map(({id, title, timeline}) => ({id, title, timeline}));
  return getDb().select({ id: competitionsTable.id, title: competitionsTable.title, timeline: competitionsTable.timelineJson }).from(competitionsTable)
    .where(competitionIds === null ? undefined : competitionIds.length ? inArray(competitionsTable.id, competitionIds) : sql`false`)
    .orderBy(desc(competitionsTable.registrationStartAt), desc(competitionsTable.eventStartAt), desc(competitionsTable.createdAt));
}

export async function listCompetitions() {
  if (isDemoDataEnabled()) {
    return [...mockCompetitions].sort(compareCompetitionByRecent);
  }

  const db = getDb();
  const competitionRows = await db
    .select()
    .from(competitionsTable)
    .orderBy(
      desc(competitionsTable.registrationStartAt),
      desc(competitionsTable.eventStartAt),
      desc(competitionsTable.createdAt),
    );

  if (competitionRows.length === 0) {
    return [] as Competition[];
  }

  const competitionIds = competitionRows.map((item) => item.id);
  const descriptionHtmlList = await Promise.all(
    competitionRows.map((row) => resolveCompetitionDescription(row)),
  );

  const [faqRows, attachmentRows] = await Promise.all([
    db
      .select({
        competitionId: competitionFaqs.competitionId,
        question: competitionFaqs.question,
        answer: competitionFaqs.answer,
      })
      .from(competitionFaqs)
      .where(inArray(competitionFaqs.competitionId, competitionIds))
      .orderBy(asc(competitionFaqs.displayOrder), asc(competitionFaqs.createdAt)),
    db
      .select({
        competitionId: competitionAttachments.competitionId,
        name: competitionAttachments.name,
      })
      .from(competitionAttachments)
      .where(inArray(competitionAttachments.competitionId, competitionIds))
      .orderBy(desc(competitionAttachments.createdAt)),
  ]);

  const faqMap = new Map<string, Array<{ question: string; answer: string }>>();
  for (const row of faqRows) {
    const list = faqMap.get(row.competitionId) ?? [];
    list.push({ question: row.question, answer: row.answer });
    faqMap.set(row.competitionId, list);
  }

  const attachmentMap = new Map<string, string[]>();
  for (const row of attachmentRows) {
    const list = attachmentMap.get(row.competitionId) ?? [];
    list.push(row.name);
    attachmentMap.set(row.competitionId, list);
  }

  return competitionRows.map((row, index) =>
    buildCompetition({
      row,
      faqs: faqMap.get(row.id) ?? [],
      attachments: attachmentMap.get(row.id) ?? [],
      descriptionHtml: descriptionHtmlList[index] ?? "",
    }),
  );
}

export async function getCompetitionById(id: string) {
  if (!UUID_PATTERN.test(id.trim())) {
    return undefined;
  }

  if (isDemoDataEnabled()) {
    return mockCompetitions.find((competition) => competition.id === id);
  }

  const db = getDb();
  const row = await db.query.competitions.findFirst({
    where: eq(competitionsTable.id, id),
  });
  if (!row) {
    return undefined;
  }

  const [faqRows, attachmentRows] = await Promise.all([
    listFaqRows(db, id),
    listAttachmentRows(db, id),
  ]);

  return buildCompetition({
    row,
    faqs: faqRows,
    attachments: attachmentRows.map((item) => item.name),
    descriptionHtml: await resolveCompetitionDescription(row),
  });
}

export async function createCompetitionRecord(id: string, input: StoredCompetitionInput) {
  assertDbConfigured();
  await getDb().transaction(async db => {

    const now = new Date();
    const effectiveSlug =
      input.slug?.trim() || `${slugify(input.title)}-${now.getTime()}`;

    const normalizedMaxTeamSize =
      input.registrationMode === "team"
        ? Math.max(2, normalizeMaxTeamSize(input.maxTeamSize))
        : 1;
    const normalizedMinTeamSize =
      input.registrationMode === "team"
        ? Math.min(normalizedMaxTeamSize, Math.max(1, normalizeMaxTeamSize(input.minTeamSize ?? 2)))
        : 1;

    const inserted = await db
      .insert(competitionsTable)
      .values({
        id,
        slug: effectiveSlug,
        title: input.title,
        category: input.category,
        competitionYear: input.competitionYear,
        recognition: input.recognition,
        status: "draft",
        summary: input.summary,
        department: input.department,
        searchText: makeSearchProjection({ title: input.title, category: input.category, department: input.department }),
        registrationMode:
          input.registrationMode === "team" ? "team" : "individual",
        maxTeamSize: normalizedMaxTeamSize,
        minTeamSize: normalizedMinTeamSize,
        maxAdvisors: input.maxAdvisors ?? 2,
        advisorsRequired: input.advisorsRequired ?? false,
        registrationStartAt: input.registrationStartAt ?? null,
        registrationEndAt: input.registrationEndAt ?? null,
        eventStartAt: input.eventStartAt ?? null,
        eventEndAt: input.eventEndAt ?? null,
        location: input.location ?? null,
        coverLabel: input.coverLabel ?? null,
        description: input.description?.plainText || null,
        descriptionStorageKey: input.description?.storageKey ?? null,
        highlightsJson: input.highlights ?? [],
        subTracksJson: input.subTracks ?? [],
        timelineJson: input.timeline ?? [],
        relatedQuestionsJson: input.relatedQuestions ?? [],
        officialUrl: input.officialUrl ?? null,
        wechatArticleUrl: input.wechatArticleUrl ?? null,
        ctaType: input.ctaType ?? "internal_only",
        ctaLabelOverride: input.ctaLabelOverride ?? null,
        createdBy: input.createdBy ?? null,
      })
      .returning({ id: competitionsTable.id, registrationStartAt: competitionsTable.registrationStartAt,
        registrationEndAt: competitionsTable.registrationEndAt });

    const created = inserted[0];
    if (!created) {
      throw new Error("Failed to create competition.");
    }

    await recordCompetitionRegistrationHistory(db, { competition: created, operatorUserId: input.createdBy,
      isNew: true, reason: "创建比赛报名窗口", now });

    if (input.faqs && input.faqs.length > 0) {
      await db.insert(competitionFaqs).values(
        input.faqs.map((faq, index) => ({
          competitionId: created.id,
          question: faq.question,
          answer: faq.answer,
          displayOrder: index + 1,
        })),
      );
    }

    if (input.attachments && input.attachments.length > 0) {
      const attachments = input.attachments
        .map((value) => parseAttachmentInput(value, created.id))
        .filter((attachment) => attachment.name.length > 0);
      if (attachments.length > 0) {
        await db.insert(competitionAttachments).values(
          attachments.map((attachment) => ({
            competitionId: created.id,
            name: attachment.name,
            storageKey: attachment.storageKey,
          })),
        );
      }
    }

    await db
      .insert(registrationForms)
      .values({
        competitionId: created.id,
        status: "draft",
        applyMode: input.registrationMode === "team" ? "team" : "individual",
        maxTeamSize: normalizedMaxTeamSize,
        maxAdvisors: input.maxAdvisors ?? 2,
        advisorsRequired: input.advisorsRequired ?? false,
        createdBy: input.createdBy ?? null,
      })
      .onConflictDoNothing();

  });
}

export async function updateCompetitionInTransaction(
  tx: CompetitionTransaction,
  id: string,
  input: Partial<StoredCompetitionInput>,
) {
  const db = tx;
  const [current] = await db.select().from(competitionsTable)
    .where(eq(competitionsTable.id, id)).limit(1).for("update");
  if (!current) throw new Error("Competition not found.");

  const values: Partial<typeof competitionsTable.$inferInsert> = {
    updatedAt: new Date(),
  };

  if (input.slug !== undefined) values.slug = input.slug;
  if (input.title !== undefined) values.title = input.title;
  if (input.category !== undefined) values.category = input.category;
  if (input.competitionYear !== undefined) {
    values.competitionYear = input.competitionYear;
  }
  if (input.recognition !== undefined) values.recognition = input.recognition;
  if (input.summary !== undefined) values.summary = input.summary;
  if (input.department !== undefined) values.department = input.department;
  if (input.registrationMode !== undefined) {
    values.registrationMode =
      input.registrationMode === "team" ? "team" : "individual";
  }
  if (input.maxTeamSize !== undefined) {
    const normalized =
      input.registrationMode === "individual"
        ? 1
        : normalizeMaxTeamSize(input.maxTeamSize);
    values.maxTeamSize = normalized;
  }
  if (input.minTeamSize !== undefined) {
    const normalized =
      input.registrationMode === "individual"
        ? 1
        : normalizeMaxTeamSize(input.minTeamSize);
    values.minTeamSize = normalized;
  }
  if (input.maxAdvisors !== undefined) {
    values.maxAdvisors = input.maxAdvisors;
  }
  if (input.advisorsRequired !== undefined) {
    values.advisorsRequired = input.advisorsRequired;
  }
  if (input.registrationStartAt !== undefined) {
    values.registrationStartAt = input.registrationStartAt;
  }
  if (input.registrationEndAt !== undefined) {
    values.registrationEndAt = input.registrationEndAt;
  }
  if (input.eventStartAt !== undefined) values.eventStartAt = input.eventStartAt;
  if (input.eventEndAt !== undefined) values.eventEndAt = input.eventEndAt;
  if (input.location !== undefined) values.location = input.location;
  if (input.coverLabel !== undefined) values.coverLabel = input.coverLabel;
  if (input.highlights !== undefined) values.highlightsJson = input.highlights;
  if (input.subTracks !== undefined) values.subTracksJson = input.subTracks;
  if (input.timeline !== undefined) values.timelineJson = input.timeline;
  if (input.relatedQuestions !== undefined) {
    values.relatedQuestionsJson = input.relatedQuestions;
  }
  if (input.officialUrl !== undefined) values.officialUrl = input.officialUrl;
  if (input.wechatArticleUrl !== undefined) {
    values.wechatArticleUrl = input.wechatArticleUrl;
  }
  if (input.ctaType !== undefined) values.ctaType = input.ctaType;
  if (input.ctaLabelOverride !== undefined) {
    values.ctaLabelOverride = input.ctaLabelOverride;
  }

  const candidate = { ...current, ...values };
  values.searchText = makeSearchProjection({ title: candidate.title, category: candidate.category, department: candidate.department });
  if (candidate.registrationMode === "team" && candidate.maxTeamSize < 2) throw new Error("团队报名比赛的每队人数不能小于 2");
  if (candidate.registrationStartAt && candidate.registrationEndAt && candidate.registrationStartAt >= candidate.registrationEndAt) throw new Error("报名开始时间必须早于报名截止时间");
  if (candidate.eventStartAt && candidate.eventEndAt && candidate.eventStartAt >= candidate.eventEndAt) throw new Error("比赛开始时间必须早于比赛结束时间");

  if (input.description !== undefined) {
    values.description = input.description.plainText || null;
    values.descriptionStorageKey = input.description.storageKey;
  }

  const updated = await db
    .update(competitionsTable)
    .set(values)
    .where(eq(competitionsTable.id, id))
    .returning({ id: competitionsTable.id });

  if (updated.length === 0) {
    throw new Error("Competition not found.");
  }

  const effectiveRegistrationMode =
    (input.registrationMode as RegistrationMode | undefined) ?? undefined;
  const effectiveMaxTeamSize = values.maxTeamSize;
  if (effectiveRegistrationMode !== undefined || effectiveMaxTeamSize !== undefined || input.maxAdvisors !== undefined || input.advisorsRequired !== undefined) {
    const refreshedCompetition = await db.query.competitions.findFirst({
      where: eq(competitionsTable.id, id),
    });

    if (refreshedCompetition) {
      await db
        .insert(registrationForms)
        .values({
          competitionId: id,
          status: "draft",
          applyMode:
            refreshedCompetition.registrationMode === "team" ? "team" : "individual",
          maxTeamSize: refreshedCompetition.maxTeamSize,
          maxAdvisors: refreshedCompetition.maxAdvisors ?? 2,
          advisorsRequired: refreshedCompetition.advisorsRequired ?? false,
        })
        .onConflictDoNothing();

      await db
        .update(registrationForms)
        .set({
          applyMode:
            refreshedCompetition.registrationMode === "team" ? "team" : "individual",
          maxTeamSize: refreshedCompetition.maxTeamSize,
          maxAdvisors: refreshedCompetition.maxAdvisors ?? 2,
          advisorsRequired: refreshedCompetition.advisorsRequired ?? false,
          updatedAt: new Date(),
        })
        .where(eq(registrationForms.competitionId, id));
    }
  }

  if (input.faqs !== undefined) {
    {
      await tx.delete(competitionFaqs).where(eq(competitionFaqs.competitionId, id));
      if (input.faqs && input.faqs.length > 0) {
        await tx.insert(competitionFaqs).values(
          input.faqs.map((faq, index) => ({
            competitionId: id,
            question: faq.question,
            answer: faq.answer,
            displayOrder: index + 1,
          })),
        );
      }
    }
  }

  if (input.attachments !== undefined) {
    {
      const existingRows = await tx
        .select({
          id: competitionAttachments.id,
          name: competitionAttachments.name,
          storageKey: competitionAttachments.storageKey,
          visibility: competitionAttachments.visibility,
          mimeType: competitionAttachments.mimeType,
          sizeBytes: competitionAttachments.sizeBytes,
          createdAt: competitionAttachments.createdAt,
        })
        .from(competitionAttachments)
        .where(eq(competitionAttachments.competitionId, id));
      const existingByName = new Map(
        existingRows.map((row) => [row.name, row]),
      );
      const existingById = new Map(
        existingRows.map((row) => [row.id, row]),
      );
      const usedExistingIds = new Set<string>();
      const attachments = input.attachments
        .map((value) => parseAttachmentInput(value, id))
        .filter((attachment) => attachment.name.length > 0)
        .map((attachment) => {
          let referencedRows = attachment.rawStorageKey && !attachment.attachmentId
            ? existingRows.filter((row) => row.storageKey === attachment.rawStorageKey)
            : [];
          if (attachment.storageKey && referencedRows.length === 0) {
            referencedRows = existingRows.filter((row) =>
              normalizePublicAttachmentStorageKey(row.storageKey, id) === attachment.storageKey);
          }
          if (referencedRows.length > 1) {
            throw new Error("附件引用格式不合法，请刷新比赛后重试。");
          }
          const explicitExisting = attachment.attachmentId
            ? existingById.get(attachment.attachmentId)
            : referencedRows[0];
          const existing =
            explicitExisting ??
            (attachment.attachmentId || attachment.storageKey
              ? undefined
              : existingByName.get(attachment.name));
          if (existing && usedExistingIds.has(existing.id)) return null;
          if (existing) usedExistingIds.add(existing.id);
          return {
            ...(existing
              ? {
                  id: existing.id,
                  visibility: existing.visibility,
                  mimeType: existing.mimeType,
                  sizeBytes: existing.sizeBytes,
                  createdAt: existing.createdAt,
                }
              : {}),
            competitionId: id,
            name: attachment.name,
            storageKey:
              existing?.storageKey || attachment.storageKey || "",
          };
        })
        .filter((attachment) => attachment !== null);

      await tx
        .delete(competitionAttachments)
        .where(eq(competitionAttachments.competitionId, id));
      if (attachments.length > 0) {
        await tx.insert(competitionAttachments).values(attachments);
      }
    }
  }

  return id;
}

export async function deleteCompetition(id: string) {
  assertDbConfigured();
  const db = getDb();
  const deleted = await db
    .delete(competitionsTable)
    .where(eq(competitionsTable.id, id))
    .returning({ id: competitionsTable.id });
  return deleted.length > 0;
}
