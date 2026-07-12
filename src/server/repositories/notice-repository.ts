import { and, desc, eq, gt, isNull, or } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import {
  notices as mockNotices,
  type NoticeRecord,
} from "@/lib/mock-data";
import { competitionNotices, competitions } from "@/lib/db/schema";
import {
  resolveRichTextContent,
  storeRichTextContent,
} from "@/server/services/rich-text-content-service";

const WRITE_DISABLED_MESSAGE =
  "当前未配置数据库，写操作已禁用。请先配置 DATABASE_URL。";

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

async function hydrateNoticeContent<T extends { content: string; contentStorageKey: string | null }>(
  row: T,
) {
  return {
    ...row,
    content: await resolveRichTextContent({
      storageKey: row.contentStorageKey,
      fallbackPlainText: row.content,
    }),
  };
}

export async function listNotices() {
  if (!isDatabaseConfigured()) {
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
  if (!isDatabaseConfigured()) {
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

interface NoticeWriteInput {
  competitionId: string | null;
  title: string;
  content: string;
  status: "draft" | "published" | "withdrawn";
  operatorUserId?: string;
}

export async function createNotice(input: NoticeWriteInput) {
  if (!isDatabaseConfigured()) {
    throw new Error(WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  const inserted = await db
    .insert(competitionNotices)
    .values({
      competitionId: input.competitionId,
      title: input.title,
      content: "",
      status: input.status,
      deliveryScope: input.competitionId ? "competition" : "global",
      publishedAt: input.status === "published" ? new Date() : null,
      createdBy: input.operatorUserId ?? null,
      updatedBy: input.operatorUserId ?? null,
    })
    .returning({ id: competitionNotices.id });

  const next = inserted[0];
  if (!next) {
    throw new Error("Failed to create notice.");
  }

  const storedContent = await storeRichTextContent({
    entityType: "notice",
    entityId: next.id,
    fieldName: "content",
    html: input.content,
  });
  await db
    .update(competitionNotices)
    .set({
      content: storedContent.plainText,
      contentStorageKey: storedContent.storageKey,
      updatedAt: new Date(),
    })
    .where(eq(competitionNotices.id, next.id));

  return (await getNoticeById(next.id))!;
}

interface NoticeUpdateInput {
  competitionId?: string | null;
  title?: string;
  content?: string;
  status?: "draft" | "published" | "withdrawn";
  operatorUserId?: string;
}

export async function updateNotice(id: string, input: NoticeUpdateInput) {
  if (!isDatabaseConfigured()) {
    throw new Error(WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  const contentUpdate =
    input.content === undefined
      ? null
      : await storeRichTextContent({
          entityType: "notice",
          entityId: id,
          fieldName: "content",
          html: input.content,
        });

  const updated = await db
    .update(competitionNotices)
    .set({
      competitionId: input.competitionId,
      deliveryScope:
        input.competitionId === undefined
          ? undefined
          : input.competitionId
            ? "competition"
            : "global",
      title: input.title,
      content: contentUpdate?.plainText ?? input.content,
      contentStorageKey:
        contentUpdate === null ? undefined : contentUpdate.storageKey,
      status: input.status,
      publishedAt:
        input.status === "published"
          ? new Date()
          : input.status === "draft"
            ? null
            : undefined,
      updatedBy: input.operatorUserId ?? null,
      updatedAt: new Date(),
    })
    .where(eq(competitionNotices.id, id))
    .returning({ id: competitionNotices.id });

  if (updated.length === 0) {
    throw new Error("Notice not found.");
  }

  return (await getNoticeById(id))!;
}

export async function deleteNotice(id: string) {
  if (!isDatabaseConfigured()) {
    throw new Error(WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  const deleted = await db
    .delete(competitionNotices)
    .where(eq(competitionNotices.id, id))
    .returning({ id: competitionNotices.id });

  return deleted.length > 0;
}
