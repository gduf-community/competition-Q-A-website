import { asc, desc, eq, inArray } from "drizzle-orm";

import { getDb, type Database } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import {
  competitions as mockCompetitions,
  type Competition,
  type RegistrationMode,
} from "@/lib/mock-data";
import {
  competitionAttachments,
  competitionFaqs,
  competitions as competitionsTable,
  registrationForms,
} from "@/lib/db/schema";
import type { CompetitionRecognition } from "@/lib/types";
import {
  resolveRichTextContent,
  storeRichTextContent,
} from "@/server/services/rich-text-content-service";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function resolveSortTimestamp(value: string | null | undefined) {
  if (!value) return Number.MAX_SAFE_INTEGER;
  const timestamp = new Date(value).getTime();
  return Number.isNaN(timestamp) ? Number.MAX_SAFE_INTEGER : timestamp;
}

function compareCompetitionByRecent(
  a: Pick<Competition, "registrationStartAt" | "eventStartAt" | "title">,
  b: Pick<Competition, "registrationStartAt" | "eventStartAt" | "title">,
) {
  const aRegistration = resolveSortTimestamp(a.registrationStartAt);
  const bRegistration = resolveSortTimestamp(b.registrationStartAt);
  if (aRegistration !== bRegistration) {
    return bRegistration - aRegistration;
  }

  const aEvent = resolveSortTimestamp(a.eventStartAt);
  const bEvent = resolveSortTimestamp(b.eventStartAt);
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

function sanitizeFileSegment(input: string) {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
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
export type CompetitionTransaction = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

function assertDbConfigured() {
  if (!isDatabaseConfigured()) {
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

async function resolveCompetitionDescription(row: CompetitionRow) {
  return resolveRichTextContent({
    storageKey: row.descriptionStorageKey,
    fallbackPlainText: row.description ?? row.summary,
  });
}

export async function listCompetitions() {
  if (!isDatabaseConfigured()) {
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

  if (!isDatabaseConfigured()) {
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

export async function createCompetition(input: CompetitionWriteInput) {
  assertDbConfigured();
  const db = getDb();

  const now = new Date();
  const effectiveSlug =
    input.slug?.trim() || `${slugify(input.title)}-${now.getTime()}`;

  const normalizedMaxTeamSize =
    input.registrationMode === "team"
      ? Math.max(2, normalizeMaxTeamSize(input.maxTeamSize))
      : 1;

  const inserted = await db
    .insert(competitionsTable)
    .values({
      slug: effectiveSlug,
      title: input.title,
      category: input.category,
      competitionYear: input.competitionYear,
      recognition: input.recognition,
      status: "draft",
      summary: input.summary,
      department: input.department,
      registrationMode:
        input.registrationMode === "team" ? "team" : "individual",
      maxTeamSize: normalizedMaxTeamSize,
      maxAdvisors: input.maxAdvisors ?? 2,
      advisorsRequired: input.advisorsRequired ?? false,
      registrationStartAt: input.registrationStartAt ?? null,
      registrationEndAt: input.registrationEndAt ?? null,
      eventStartAt: input.eventStartAt ?? null,
      eventEndAt: input.eventEndAt ?? null,
      location: input.location ?? null,
      coverLabel: input.coverLabel ?? null,
      description: null,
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
    .returning({ id: competitionsTable.id });

  const created = inserted[0];
  if (!created) {
    throw new Error("Failed to create competition.");
  }

  if (input.description !== undefined && input.description !== null) {
    const storedDescription = await storeRichTextContent({
      entityType: "competition",
      entityId: created.id,
      fieldName: "description",
      html: input.description,
    });
    await db
      .update(competitionsTable)
      .set({
        description: storedDescription.plainText || null,
        descriptionStorageKey: storedDescription.storageKey,
        updatedAt: new Date(),
      })
      .where(eq(competitionsTable.id, created.id));
  }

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
    await db.insert(competitionAttachments).values(
      input.attachments.map((name, index) => ({
        competitionId: created.id,
        name,
        storageKey: `competition/${created.id}/${index + 1}-${sanitizeFileSegment(name)}`,
      })),
    );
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

  const competition = await getCompetitionById(created.id);
  if (!competition) {
    throw new Error("Competition created, but fetch failed.");
  }
  return competition;
}

export async function updateCompetitionInTransaction(
  tx: CompetitionTransaction,
  id: string,
  input: CompetitionUpdateInput,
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
  if (candidate.registrationMode === "team" && candidate.maxTeamSize < 2) throw new Error("团队报名比赛的每队人数不能小于 2");
  if (candidate.registrationStartAt && candidate.registrationEndAt && candidate.registrationStartAt >= candidate.registrationEndAt) throw new Error("报名开始时间必须早于报名截止时间");
  if (candidate.eventStartAt && candidate.eventEndAt && candidate.eventStartAt >= candidate.eventEndAt) throw new Error("比赛开始时间必须早于比赛结束时间");

  const descriptionUpdate =
    input.description === undefined
      ? null
      : await storeRichTextContent({
          entityType: "competition",
          entityId: id,
          fieldName: "description",
          html: input.description,
        });
  if (descriptionUpdate) {
    values.description = descriptionUpdate.plainText || null;
    values.descriptionStorageKey = descriptionUpdate.storageKey;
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
      await tx
        .delete(competitionAttachments)
        .where(eq(competitionAttachments.competitionId, id));
      if (input.attachments && input.attachments.length > 0) {
        await tx.insert(competitionAttachments).values(
          input.attachments.map((name, index) => ({
            competitionId: id,
            name,
            storageKey: `competition/${id}/${index + 1}-${sanitizeFileSegment(name)}`,
          })),
        );
      }
    }
  }

  return id;
}

// Existing callers keep the same DTO; all SQL now shares one transaction.
export async function updateCompetition(id: string, input: CompetitionUpdateInput) {
  assertDbConfigured();
  await getDb().transaction(tx => updateCompetitionInTransaction(tx, id, input));
  const refreshed = await getCompetitionById(id);
  if (!refreshed) throw new Error("Competition updated, but fetch failed.");
  return refreshed;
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
