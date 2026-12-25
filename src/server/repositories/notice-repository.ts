import {
  resolveNoticeLastOperator,
  type AdminNoticeRecord,
  type AdminNoticeSummaryRecord,
  type NoticeOperatorKind,
  type PublishedNoticeRecord,
} from "@/lib/contracts/portal";
export type {
  AdminNoticeRecord,
  AdminNoticeSummaryRecord,
  NoticeLastOperator,
  PublishedNoticeRecord,
} from "@/lib/contracts/portal";
import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import type { NoticeRecord } from "@/lib/types";
import { notices as mockNotices } from "@/lib/mock-data";
import { competitionNotices, competitions, users } from "@/lib/db/schema";
import {
  resolveRichTextContent,
  type StoredRichTextContent,
} from "@/lib/storage/rich-text";

function toIso(value: string | Date | null | undefined) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

const lastOperatorJoinCondition = sql`${users.id} = CASE WHEN ${competitionNotices.updatedBy} IS NOT NULL THEN ${competitionNotices.updatedBy} WHEN ${competitionNotices.updatedByKind} = 'unknown' AND ${competitionNotices.updatedAt} = ${competitionNotices.createdAt} THEN ${competitionNotices.createdBy} ELSE NULL END`;

function mapMockNotice(notice: NoticeRecord): AdminNoticeRecord {
  return {
    ...notice,
    publishedAt: toIso(notice.publishedAt),
    updatedAt: toIso(notice.updatedAt),
    lastOperator: resolveNoticeLastOperator({}),
  };
}

async function hydrateNoticeContent<T extends { id: string; content: string; contentStorageKey: string | null }>(
  row: T,
) {
  return {
    ...row,
    content: await resolveRichTextContent({
      entityType: "notice", entityId: row.id,
      storageKey: row.contentStorageKey,
      fallbackPlainText: row.content,
    }),
  };
}

export async function listNotices() {
  if (isDemoDataEnabled()) {
    return mockNotices.map(mapMockNotice);
  }

  const db = getDb();
  const rows = await db
    .select({
      id: competitionNotices.id,
      competitionId: competitionNotices.competitionId,
      title: competitionNotices.title,
      content: competitionNotices.content,
      contentStorageKey: competitionNotices.contentStorageKey,
      status: competitionNotices.status,
      priority: competitionNotices.priority,
      deliveryScope: competitionNotices.deliveryScope,
      allowPopup: competitionNotices.allowPopup,
      publishedAt: competitionNotices.publishedAt,
      expiresAt: competitionNotices.expiresAt,
      updatedAt: competitionNotices.updatedAt,
      competitionTitle: competitions.title,
      updatedByKind: competitionNotices.updatedByKind,
      lastOperatorId: users.id,
      lastOperatorName: users.name,
    })
    .from(competitionNotices)
    .leftJoin(competitions, eq(competitionNotices.competitionId, competitions.id))
    .leftJoin(users, lastOperatorJoinCondition)
    .orderBy(desc(competitionNotices.updatedAt));

  const hydrated = await Promise.all(rows.map((row) => hydrateNoticeContent(row)));

  return hydrated.map<AdminNoticeRecord>((row) => ({
    id: row.id,
    competitionId: row.competitionId,
    title: row.title,
    content: row.content,
    competition: row.competitionTitle ?? "",
    status: row.status,
    priority: row.priority,
    deliveryScope: row.deliveryScope,
    allowPopup: row.allowPopup,
    publishedAt: toIso(row.publishedAt),
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
    lastOperator: resolveNoticeLastOperator({
      operatorId: row.lastOperatorId,
      operatorName: row.lastOperatorName,
      isSystem: row.updatedByKind === "system",
    }),
  }));
}

export async function listNoticeSummaries(
  competitionIds: string[] | null,
): Promise<AdminNoticeSummaryRecord[]> {
  if (isDemoDataEnabled()) return mockNotices.filter(item => competitionIds === null || (item.competitionId && competitionIds.includes(item.competitionId)))
    .map(item => { const { content, ...summary } = mapMockNotice(item); return { ...summary, excerpt: (content ?? "").replace(/<[^>]*>/g, " ").slice(0, 120) }; });
  const rows = await getDb().select({
    id: competitionNotices.id, competitionId: competitionNotices.competitionId,
    title: competitionNotices.title, excerpt: sql<string>`left(${competitionNotices.content}, 120)`,
    status: competitionNotices.status, priority: competitionNotices.priority,
    deliveryScope: competitionNotices.deliveryScope, allowPopup: competitionNotices.allowPopup,
    publishedAt: competitionNotices.publishedAt, expiresAt: competitionNotices.expiresAt,
    updatedAt: competitionNotices.updatedAt, competition: sql<string>`coalesce(${competitions.title}, '')`,
    updatedByKind: competitionNotices.updatedByKind,
    lastOperatorId: users.id, lastOperatorName: users.name,
  }).from(competitionNotices)
    .leftJoin(competitions, eq(competitionNotices.competitionId, competitions.id))
    .leftJoin(users, lastOperatorJoinCondition)
    .where(competitionIds === null ? undefined : competitionIds.length ? inArray(competitionNotices.competitionId, competitionIds) : sql`false`)
    .orderBy(desc(competitionNotices.updatedAt), desc(competitionNotices.id));
  return rows.map(({ updatedByKind, lastOperatorId, lastOperatorName, ...row }) => ({
    ...row,
    publishedAt: toIso(row.publishedAt),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
    lastOperator: resolveNoticeLastOperator({
      operatorId: lastOperatorId,
      operatorName: lastOperatorName,
      isSystem: updatedByKind === "system",
    }),
  }));
}

export async function listPublishedNotices(limit = 4, offset = 0) {
  if (isDemoDataEnabled()) {
    return mockNotices
      .map(mapMockNotice)
      .filter(
        (item) =>
          item.status === "published" &&
          (!item.expiresAt || new Date(item.expiresAt).getTime() > Date.now()),
      )
      .slice(offset, offset + limit)
      .map<PublishedNoticeRecord>((item) => ({
        id: item.id,
        competitionId: item.competitionId,
        competitionTitle: item.competition || null,
        title: item.title,
        content: item.content ?? "",
        priority: item.priority,
        deliveryScope: item.deliveryScope,
        allowPopup: item.allowPopup,
        publishedAt: toIso(item.publishedAt),
        expiresAt: item.expiresAt,
        updatedAt: toIso(item.updatedAt),
      }));
  }

  const db = getDb();
  const rows = await db
    .select({
      id: competitionNotices.id,
      competitionId: competitionNotices.competitionId,
      title: competitionNotices.title,
      content: competitionNotices.content,
      contentStorageKey: competitionNotices.contentStorageKey,
      priority: competitionNotices.priority,
      deliveryScope: competitionNotices.deliveryScope,
      allowPopup: competitionNotices.allowPopup,
      publishedAt: competitionNotices.publishedAt,
      expiresAt: competitionNotices.expiresAt,
      updatedAt: competitionNotices.updatedAt,
      competitionTitle: competitions.title,
    })
    .from(competitionNotices)
    .leftJoin(competitions, eq(competitionNotices.competitionId, competitions.id))
    .where(
      and(
        eq(competitionNotices.status, "published"),
        or(
          isNull(competitionNotices.expiresAt),
          gt(competitionNotices.expiresAt, new Date()),
        ),
      ),
    )
    .orderBy(desc(competitionNotices.updatedAt), desc(competitionNotices.id))
    .limit(limit)
    .offset(offset);

  const hydrated = await Promise.all(rows.map((row) => hydrateNoticeContent(row)));

  return hydrated.map<PublishedNoticeRecord>((row) => ({
    id: row.id,
    competitionId: row.competitionId,
    competitionTitle: row.competitionTitle,
    title: row.title,
    content: row.content,
    priority: row.priority,
    deliveryScope: row.deliveryScope,
    allowPopup: row.allowPopup,
    publishedAt: toIso(row.publishedAt),
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export async function countPublishedNotices(): Promise<number> {
  if (isDemoDataEnabled()) {
    return mockNotices
      .map(mapMockNotice)
      .filter(
        (item) =>
          item.status === "published" &&
          (!item.expiresAt || new Date(item.expiresAt).getTime() > Date.now()),
      ).length;
  }
  const [row] = await getDb()
    .select({ total: sql<number>`count(*)::int` })
    .from(competitionNotices)
    .where(
      and(
        eq(competitionNotices.status, "published"),
        or(
          isNull(competitionNotices.expiresAt),
          gt(competitionNotices.expiresAt, new Date()),
        ),
      ),
    );
  return row?.total ?? 0;
}

export async function getNoticeById(id: string, options: { summary?: boolean } = {}) {
  if (isDemoDataEnabled()) {
    const notice = mockNotices.find(item => item.id === id);
    return notice ? mapMockNotice({ ...notice, ...(options.summary ? { content: "" } : {}) }) : undefined;
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return undefined;
  // Navigation needs publication metadata only. Editors hydrate exactly one body.
  const [row] = await getDb().select({
    id: competitionNotices.id, competitionId: competitionNotices.competitionId,
    title: competitionNotices.title, status: competitionNotices.status,
    priority: competitionNotices.priority, deliveryScope: competitionNotices.deliveryScope,
    allowPopup: competitionNotices.allowPopup, publishedAt: competitionNotices.publishedAt,
    expiresAt: competitionNotices.expiresAt, updatedAt: competitionNotices.updatedAt,
    content: options.summary ? sql<string>`''` : competitionNotices.content,
    contentStorageKey: options.summary ? sql<null>`NULL` : competitionNotices.contentStorageKey,
    competitionTitle: competitions.title,
    updatedByKind: competitionNotices.updatedByKind,
    lastOperatorId: users.id,
    lastOperatorName: users.name,
  }).from(competitionNotices)
    .leftJoin(competitions, eq(competitionNotices.competitionId, competitions.id))
    .leftJoin(users, lastOperatorJoinCondition)
    .where(eq(competitionNotices.id, id)).limit(1);
  if (!row) return undefined;
  const content = options.summary ? "" : (await hydrateNoticeContent(row)).content;
  return {
    id: row.id, competitionId: row.competitionId, title: row.title, content,
    competition: row.competitionTitle ?? "", status: row.status, priority: row.priority,
    deliveryScope: row.deliveryScope, allowPopup: row.allowPopup,
    publishedAt: toIso(row.publishedAt), expiresAt: row.expiresAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
    lastOperator: resolveNoticeLastOperator({
      operatorId: row.lastOperatorId,
      operatorName: row.lastOperatorName,
      isSystem: row.updatedByKind === "system",
    }),
  } satisfies AdminNoticeRecord;
}

export interface NoticeWriteInput {
  competitionId: string | null;
  title: string;
  content: string;
  status: "draft" | "published" | "withdrawn";
}
export type NoticeUpdateInput = Partial<NoticeWriteInput>;
type StoredNoticeInput = Omit<NoticeWriteInput, "content"> & { content: Pick<StoredRichTextContent, "plainText" | "storageKey"> };

export async function getNoticeWriteState(id: string) {
  const [row] = await getDb().select({ id: competitionNotices.id, competitionId: competitionNotices.competitionId,
    version: sql<string>`xmin::text` }).from(competitionNotices).where(eq(competitionNotices.id, id));
  return row;
}

export async function createNoticeRecord(
  id: string,
  input: StoredNoticeInput,
  operatorUserId?: string,
  operatorKind?: NoticeOperatorKind,
) {
  const kind: NoticeOperatorKind = operatorKind ?? (operatorUserId ? "user" : "unknown");
  const actorId = kind === "system" ? null : (operatorUserId ?? null);
  await getDb().insert(competitionNotices).values({
    id, competitionId: input.competitionId, title: input.title, content: input.content.plainText,
    contentStorageKey: input.content.storageKey, status: input.status,
    deliveryScope: input.competitionId ? "competition" : "global",
    publishedAt: input.status === "published" ? new Date() : null,
    createdBy: actorId, updatedBy: actorId, updatedByKind: kind,
  });
}

export async function updateNoticeRecord(
  id: string,
  version: string,
  input: Partial<StoredNoticeInput>,
  operatorUserId?: string,
  operatorKind?: NoticeOperatorKind,
) {
  const kind: NoticeOperatorKind = operatorKind ?? (operatorUserId ? "user" : "unknown");
  const actorId = kind === "system" ? null : (operatorUserId ?? null);
  const updated = await getDb().update(competitionNotices).set({
    competitionId: input.competitionId,
    deliveryScope: input.competitionId === undefined ? undefined : input.competitionId ? "competition" : "global",
    title: input.title, content: input.content?.plainText, contentStorageKey: input.content?.storageKey,
    status: input.status,
    publishedAt: input.status === "published" ? new Date() : input.status === "draft" ? null : undefined,
    updatedBy: actorId, updatedByKind: kind, updatedAt: new Date(),
  }).where(and(eq(competitionNotices.id, id), sql`xmin::text = ${version}`)).returning({ id: competitionNotices.id });
  return updated.length > 0;
}

export async function deleteNoticeRecord(id: string, version: string) {
  const deleted = await getDb().delete(competitionNotices)
    .where(and(eq(competitionNotices.id, id), sql`xmin::text = ${version}`)).returning({ id: competitionNotices.id });
  return deleted.length > 0;
}
