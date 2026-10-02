import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import {
  notices as mockNotices,
  type NoticeRecord,
} from "@/lib/mock-data";
import { competitionNotices, competitions } from "@/lib/db/schema";
import {
  resolveRichTextContent,
  type StoredRichTextContent,
} from "@/lib/storage/rich-text";

export type AdminNoticeRecord = NoticeRecord;

export interface PublishedNoticeRecord {
  id: string;
  competitionId: string | null;
  competitionTitle: string | null;
  title: string;
  content: string;
  priority: NoticeRecord["priority"];
  deliveryScope: NoticeRecord["deliveryScope"];
  allowPopup: boolean;
  publishedAt: string;
  expiresAt: string | null;
  updatedAt: string;
}

function toIso(value: string | Date | null | undefined) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

function mapMockNotice(notice: NoticeRecord): AdminNoticeRecord {
  return {
    ...notice,
    publishedAt: toIso(notice.publishedAt),
    updatedAt: toIso(notice.updatedAt),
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
    })
    .from(competitionNotices)
    .leftJoin(competitions, eq(competitionNotices.competitionId, competitions.id))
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
  }));
}

export async function listPublishedNotices(limit = 4) {
  if (isDemoDataEnabled()) {
    return mockNotices
      .map(mapMockNotice)
      .filter(
        (item) =>
          item.status === "published" &&
          (!item.expiresAt || new Date(item.expiresAt).getTime() > Date.now()),
      )
      .slice(0, limit)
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
    .orderBy(desc(competitionNotices.updatedAt))
    .limit(limit);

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

export async function getNoticeById(id: string) {
  const notices = await listNotices();
  return notices.find((item) => item.id === id);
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

export async function createNoticeRecord(id: string, input: StoredNoticeInput, operatorUserId?: string) {
  await getDb().insert(competitionNotices).values({
    id, competitionId: input.competitionId, title: input.title, content: input.content.plainText,
    contentStorageKey: input.content.storageKey, status: input.status,
    deliveryScope: input.competitionId ? "competition" : "global",
    publishedAt: input.status === "published" ? new Date() : null,
    createdBy: operatorUserId ?? null, updatedBy: operatorUserId ?? null,
  });
}

export async function updateNoticeRecord(id: string, version: string, input: Partial<StoredNoticeInput>, operatorUserId?: string) {
  const updated = await getDb().update(competitionNotices).set({
    competitionId: input.competitionId,
    deliveryScope: input.competitionId === undefined ? undefined : input.competitionId ? "competition" : "global",
    title: input.title, content: input.content?.plainText, contentStorageKey: input.content?.storageKey,
    status: input.status,
    publishedAt: input.status === "published" ? new Date() : input.status === "draft" ? null : undefined,
    updatedBy: operatorUserId ?? null, updatedAt: new Date(),
  }).where(and(eq(competitionNotices.id, id), sql`xmin::text = ${version}`)).returning({ id: competitionNotices.id });
  return updated.length > 0;
}

export async function deleteNoticeRecord(id: string, version: string) {
  const deleted = await getDb().delete(competitionNotices)
    .where(and(eq(competitionNotices.id, id), sql`xmin::text = ${version}`)).returning({ id: competitionNotices.id });
  return deleted.length > 0;
}
