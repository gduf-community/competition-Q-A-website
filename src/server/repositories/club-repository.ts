import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import {
  clubAdmins,
  clubContacts,
  clubContentLogs,
  clubContents,
  clubs,
  users,
} from "@/lib/db/schema";
import type {
  ClubContactType,
  ClubContentStatus,
  ClubContentType,
} from "@/lib/types";
import {
  resolveRichTextContent,
  storeRichTextContent,
} from "@/server/services/rich-text-content-service";
import {
  ClubNotFoundError,
  ClubStatusConflictError,
  ClubValidationError,
} from "@/server/errors/club-errors";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ClubRow {
  id: string;
  slug: string;
  name: string;
  shortName: string | null;
  slogan: string | null;
  description: string;
  coverImage: string | null;
  themeColor: string | null;
  logoUrl: string | null;
  focusAreas: string[];
  joinGuide: string | null;
  isActive: boolean;
  displayOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ClubContactRow {
  id: string;
  clubId: string;
  contactType: ClubContactType;
  label: string | null;
  value: string;
  displayOrder: number;
}

export interface ClubContentRow {
  id: string;
  clubId: string;
  authorId: string;
  contentType: ClubContentType;
  title: string;
  content: string;
  coverImage: string | null;
  coverImages: string[];
  status: ClubContentStatus;
  recruitmentStartAt: Date | null;
  recruitmentEndAt: Date | null;
  registrationUrl: string | null;
  eventStartAt: Date | null;
  eventEndAt: Date | null;
  eventLocation: string | null;
  reviewerId: string | null;
  reviewComment: string | null;
  reviewedAt: Date | null;
  publishedAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ClubContentSummaryRow {
  id: string;
  clubId: string;
  contentType: ClubContentType;
  title: string;
  coverImage: string | null;
  coverImages: string[];
  status: ClubContentStatus;
  recruitmentStartAt: Date | null;
  recruitmentEndAt: Date | null;
  registrationUrl: string | null;
  eventStartAt: Date | null;
  eventEndAt: Date | null;
  eventLocation: string | null;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ClubContentForReviewRow extends ClubContentRow {
  clubName: string;
  clubSlug: string;
  authorName: string;
}

export interface ClubAdminRow {
  id: string;
  clubId: string;
  userId: string;
  userName: string;
  userEmail: string;
  grantedBy: string | null;
  createdAt: Date;
}

export interface OperationMeta {
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface CreateClubInput {
  slug: string;
  name: string;
  shortName?: string | null;
  slogan?: string | null;
  description?: string | null;
  coverImage?: string | null;
  themeColor?: string | null;
  logoUrl?: string | null;
  focusAreas?: string[];
  joinGuide?: string | null;
  isActive?: boolean;
  displayOrder?: number;
}

export interface UpdateClubInput {
  name?: string;
  shortName?: string | null;
  slogan?: string | null;
  description?: string | null;
  coverImage?: string | null;
  themeColor?: string | null;
  logoUrl?: string | null;
  focusAreas?: string[];
  joinGuide?: string | null;
  isActive?: boolean;
  displayOrder?: number;
}

/**
 * 仅允许业务字段更新，状态类字段（status / reviewerId / reviewComment /
 * reviewedAt / publishedAt / archivedAt）以及 authorId / clubId
 * 一律禁止通过该接口修改，只能通过专用状态接口变更。
 */
export interface UpdateClubContentInput {
  title?: string;
  content?: string;
  coverImage?: string | null;
  coverImages?: string[];
  recruitmentStartAt?: string | null;
  recruitmentEndAt?: string | null;
  registrationUrl?: string | null;
  eventStartAt?: string | null;
  eventEndAt?: string | null;
  eventLocation?: string | null;
}

export interface CreateClubContentInput extends UpdateClubContentInput {
  clubId: string;
  contentType: ClubContentType;
  title: string;
}

export interface UpsertContactInput {
  contactType: ClubContactType;
  label?: string | null;
  value: string;
  displayOrder?: number;
}

const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 20;

function assertDb() {
  if (!isDatabaseConfigured()) {
    throw new Error("数据库未配置。");
  }
  return getDb();
}

function clampLimit(limit: number | undefined) {
  if (!limit || !Number.isFinite(limit) || limit <= 0) {
    return DEFAULT_PAGE_SIZE;
  }
  return Math.min(Math.floor(limit), MAX_PAGE_SIZE);
}

function clampOffset(offset: number | undefined) {
  if (!offset || !Number.isFinite(offset) || offset < 0) {
    return 0;
  }
  return Math.floor(offset);
}

function toDateOrNull(value: string | null | undefined) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new ClubValidationError(`无效的时间格式：${value}`);
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Row hydration
// ---------------------------------------------------------------------------

async function toClubRow(row: typeof clubs.$inferSelect): Promise<ClubRow> {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    shortName: row.shortName,
    slogan: row.slogan,
    description: await resolveRichTextContent({
      storageKey: row.descriptionStorageKey,
      fallbackPlainText: row.description,
    }),
    coverImage: row.coverImage,
    themeColor: row.themeColor,
    logoUrl: row.logoUrl,
    focusAreas: row.focusAreas ?? [],
    joinGuide: row.joinGuide,
    isActive: row.isActive,
    displayOrder: row.displayOrder,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function toClubContentRow(
  row: typeof clubContents.$inferSelect,
): Promise<ClubContentRow> {
  return {
    id: row.id,
    clubId: row.clubId,
    authorId: row.authorId,
    contentType: row.contentType,
    title: row.title,
    content: await resolveRichTextContent({
      storageKey: row.contentStorageKey,
      fallbackPlainText: row.content,
    }),
    coverImage: row.coverImage,
    coverImages: row.coverImagesJson ?? [],
    status: row.status,
    recruitmentStartAt: row.recruitmentStartAt,
    recruitmentEndAt: row.recruitmentEndAt,
    registrationUrl: row.registrationUrl,
    eventStartAt: row.eventStartAt,
    eventEndAt: row.eventEndAt,
    eventLocation: row.eventLocation,
    reviewerId: row.reviewerId,
    reviewComment: row.reviewComment,
    reviewedAt: row.reviewedAt,
    publishedAt: row.publishedAt,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toClubContentSummaryRow(
  row: typeof clubContents.$inferSelect,
): ClubContentSummaryRow {
  return {
    id: row.id,
    clubId: row.clubId,
    contentType: row.contentType,
    title: row.title,
    coverImage: row.coverImage,
    coverImages: row.coverImagesJson ?? [],
    status: row.status,
    recruitmentStartAt: row.recruitmentStartAt,
    recruitmentEndAt: row.recruitmentEndAt,
    registrationUrl: row.registrationUrl,
    eventStartAt: row.eventStartAt,
    eventEndAt: row.eventEndAt,
    eventLocation: row.eventLocation,
    publishedAt: row.publishedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toContactRow(row: typeof clubContacts.$inferSelect): ClubContactRow {
  return {
    id: row.id,
    clubId: row.clubId,
    contactType: row.contactType,
    label: row.label,
    value: row.value,
    displayOrder: row.displayOrder,
  };
}

// ---------------------------------------------------------------------------
// 社团基础查询
// ---------------------------------------------------------------------------

export async function listActiveClubs(): Promise<ClubRow[]> {
  const db = assertDb();
  const rows = await db.query.clubs.findMany({
    where: eq(clubs.isActive, true),
    orderBy: [asc(clubs.displayOrder), asc(clubs.id)],
  });
  return Promise.all(rows.map(toClubRow));
}

export async function listAllClubs(): Promise<ClubRow[]> {
  const db = assertDb();
  const rows = await db.query.clubs.findMany({
    orderBy: [asc(clubs.displayOrder), asc(clubs.id)],
  });
  return Promise.all(rows.map(toClubRow));
}

export async function getClubBySlug(slug: string): Promise<ClubRow | null> {
  const db = assertDb();
  const row = await db.query.clubs.findFirst({
    where: eq(clubs.slug, slug.trim().toLowerCase()),
  });
  return row ? toClubRow(row) : null;
}

export async function getClubById(clubId: string): Promise<ClubRow | null> {
  const db = assertDb();
  const row = await db.query.clubs.findFirst({
    where: eq(clubs.id, clubId),
  });
  return row ? toClubRow(row) : null;
}

export async function createClub(input: CreateClubInput): Promise<ClubRow> {
  const db = assertDb();
  const slug = input.slug.trim().toLowerCase();
  if (!/^[a-z0-9-]{2,128}$/.test(slug)) {
    throw new ClubValidationError(
      "slug 仅支持小写字母、数字与短横线，长度 2-128。",
    );
  }

  const existing = await db.query.clubs.findFirst({
    where: eq(clubs.slug, slug),
  });
  if (existing) {
    throw new ClubValidationError("该 slug 已被占用。");
  }

  const stored = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(clubs)
      .values({
        slug,
        name: input.name,
        shortName: input.shortName ?? null,
        slogan: input.slogan ?? null,
        description: "",
        coverImage: input.coverImage ?? null,
        themeColor: input.themeColor ?? null,
        logoUrl: input.logoUrl ?? null,
        focusAreas: input.focusAreas ?? [],
        joinGuide: input.joinGuide ?? null,
        isActive: input.isActive ?? true,
        displayOrder: input.displayOrder ?? 0,
      })
      .returning();
    if (!row) {
      throw new Error("Failed to create club.");
    }

    const storedDescription = await storeRichTextContent({
      entityType: "club",
      entityId: row.id,
      fieldName: "description",
      html: input.description ?? "",
    });

    await tx
      .update(clubs)
      .set({
        description: storedDescription.plainText,
        descriptionStorageKey: storedDescription.storageKey,
        updatedAt: new Date(),
      })
      .where(eq(clubs.id, row.id));

    return row.id;
  });

  const created = await getClubById(stored);
  if (!created) {
    throw new Error("Failed to load created club.");
  }
  return created;
}

/** slug 创建后禁止修改，本函数不接受 slug 字段。 */
export async function updateClub(
  clubId: string,
  input: UpdateClubInput,
): Promise<ClubRow> {
  const db = assertDb();
  const existing = await db.query.clubs.findFirst({
    where: eq(clubs.id, clubId),
  });
  if (!existing) {
    throw new ClubNotFoundError("社团不存在。");
  }

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (input.name !== undefined) updates.name = input.name;
  if (input.shortName !== undefined) updates.shortName = input.shortName;
  if (input.slogan !== undefined) updates.slogan = input.slogan;
  if (input.coverImage !== undefined) updates.coverImage = input.coverImage;
  if (input.themeColor !== undefined) updates.themeColor = input.themeColor;
  if (input.logoUrl !== undefined) updates.logoUrl = input.logoUrl;
  if (input.focusAreas !== undefined) updates.focusAreas = input.focusAreas;
  if (input.joinGuide !== undefined) updates.joinGuide = input.joinGuide;
  if (input.isActive !== undefined) updates.isActive = input.isActive;
  if (input.displayOrder !== undefined)
    updates.displayOrder = input.displayOrder;

  if (input.description !== undefined) {
    const storedDescription = await storeRichTextContent({
      entityType: "club",
      entityId: clubId,
      fieldName: "description",
      html: input.description ?? "",
    });
    updates.description = storedDescription.plainText;
    updates.descriptionStorageKey = storedDescription.storageKey;
  }

  await db.update(clubs).set(updates).where(eq(clubs.id, clubId));

  const updated = await getClubById(clubId);
  if (!updated) {
    throw new Error("Failed to load updated club.");
  }
  return updated;
}

// ---------------------------------------------------------------------------
// 社团管理员
// ---------------------------------------------------------------------------

export async function getManagedClubIdsForUser(
  userId: string,
): Promise<string[]> {
  const db = assertDb();
  const rows = await db
    .select({ clubId: clubAdmins.clubId })
    .from(clubAdmins)
    .where(and(eq(clubAdmins.userId, userId), isNull(clubAdmins.revokedAt)));
  return rows.map((row) => row.clubId);
}

export async function listClubAdmins(
  clubId: string,
): Promise<ClubAdminRow[]> {
  const db = assertDb();
  const rows = await db
    .select({
      id: clubAdmins.id,
      clubId: clubAdmins.clubId,
      userId: clubAdmins.userId,
      grantedBy: clubAdmins.grantedBy,
      createdAt: clubAdmins.createdAt,
      userName: users.name,
      userEmail: users.email,
    })
    .from(clubAdmins)
    .innerJoin(users, eq(clubAdmins.userId, users.id))
    .where(and(eq(clubAdmins.clubId, clubId), isNull(clubAdmins.revokedAt)))
    .orderBy(desc(clubAdmins.createdAt));

  return rows.map((row) => ({
    id: row.id,
    clubId: row.clubId,
    userId: row.userId,
    userName: row.userName,
    userEmail: row.userEmail,
    grantedBy: row.grantedBy,
    createdAt: row.createdAt,
  }));
}

export async function bindClubAdmin(
  clubId: string,
  userId: string,
  grantedBy: string,
): Promise<void> {
  const db = assertDb();

  const club = await db.query.clubs.findFirst({ where: eq(clubs.id, clubId) });
  if (!club) {
    throw new ClubNotFoundError("社团不存在。");
  }
  const targetUser = await db.query.users.findFirst({
    where: eq(users.id, userId),
  });
  if (!targetUser) {
    throw new ClubNotFoundError("用户不存在。");
  }

  const existing = await db.query.clubAdmins.findFirst({
    where: and(
      eq(clubAdmins.clubId, clubId),
      eq(clubAdmins.userId, userId),
      isNull(clubAdmins.revokedAt),
    ),
  });
  if (existing) {
    // 幂等：已绑定则直接返回。
    return;
  }

  await db.insert(clubAdmins).values({ clubId, userId, grantedBy });
}

export async function unbindClubAdmin(
  clubId: string,
  userId: string,
): Promise<void> {
  const db = assertDb();
  await db
    .update(clubAdmins)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(clubAdmins.clubId, clubId),
        eq(clubAdmins.userId, userId),
        isNull(clubAdmins.revokedAt),
      ),
    );
}

// ---------------------------------------------------------------------------
// 社团内容 CRUD
// ---------------------------------------------------------------------------

export async function listClubContents(
  clubId: string,
  contentType?: ClubContentType,
  statusFilter?: ClubContentStatus,
): Promise<ClubContentRow[]> {
  const db = assertDb();
  const conditions = [eq(clubContents.clubId, clubId)];
  if (contentType) conditions.push(eq(clubContents.contentType, contentType));
  if (statusFilter) conditions.push(eq(clubContents.status, statusFilter));

  const rows = await db.query.clubContents.findMany({
    where: and(...conditions),
    orderBy: [desc(clubContents.updatedAt), desc(clubContents.id)],
  });
  return Promise.all(rows.map(toClubContentRow));
}

export async function listPublishedClubContents(
  clubId: string,
  contentType?: ClubContentType,
  limit?: number,
  offset?: number,
): Promise<ClubContentSummaryRow[]> {
  const db = assertDb();
  const conditions = [
    eq(clubContents.clubId, clubId),
    eq(clubContents.status, "published"),
  ];
  if (contentType) conditions.push(eq(clubContents.contentType, contentType));

  const rows = await db.query.clubContents.findMany({
    where: and(...conditions),
    orderBy: [desc(clubContents.publishedAt), desc(clubContents.id)],
    limit: clampLimit(limit),
    offset: clampOffset(offset),
    columns: {
      id: true,
      clubId: true,
      contentType: true,
      title: true,
      coverImage: true,
      coverImagesJson: true,
      status: true,
      recruitmentStartAt: true,
      recruitmentEndAt: true,
      registrationUrl: true,
      eventStartAt: true,
      eventEndAt: true,
      eventLocation: true,
      publishedAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  return rows.map((row) =>
    toClubContentSummaryRow(row as typeof clubContents.$inferSelect),
  );
}

export async function countPublishedClubContents(
  clubId: string,
  contentType?: ClubContentType,
): Promise<number> {
  const db = assertDb();
  const conditions = [
    eq(clubContents.clubId, clubId),
    eq(clubContents.status, "published"),
  ];
  if (contentType) conditions.push(eq(clubContents.contentType, contentType));

  const [row] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(clubContents)
    .where(and(...conditions));
  return row?.value ?? 0;
}

export async function getClubContentById(
  contentId: string,
): Promise<ClubContentRow | null> {
  const db = assertDb();
  const row = await db.query.clubContents.findFirst({
    where: eq(clubContents.id, contentId),
  });
  return row ? toClubContentRow(row) : null;
}

export async function getPublishedClubContentById(
  contentId: string,
): Promise<ClubContentRow | null> {
  const db = assertDb();
  const row = await db.query.clubContents.findFirst({
    where: and(
      eq(clubContents.id, contentId),
      eq(clubContents.status, "published"),
    ),
  });
  return row ? toClubContentRow(row) : null;
}

export async function createClubContent(
  authorId: string,
  input: CreateClubContentInput,
  meta: OperationMeta = {},
): Promise<ClubContentRow> {
  const db = assertDb();

  const club = await db.query.clubs.findFirst({
    where: eq(clubs.id, input.clubId),
  });
  if (!club) {
    throw new ClubNotFoundError("社团不存在。");
  }

  const recruitmentStartAt = toDateOrNull(input.recruitmentStartAt) ?? null;
  const recruitmentEndAt = toDateOrNull(input.recruitmentEndAt) ?? null;
  const eventStartAt = toDateOrNull(input.eventStartAt) ?? null;
  const eventEndAt = toDateOrNull(input.eventEndAt) ?? null;

  const contentId = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(clubContents)
      .values({
        clubId: input.clubId,
        authorId,
        contentType: input.contentType,
        title: input.title,
        content: "",
        coverImage: input.coverImage ?? null,
        coverImagesJson: input.coverImages ?? [],
        status: "draft",
        recruitmentStartAt,
        recruitmentEndAt,
        registrationUrl: input.registrationUrl ?? null,
        eventStartAt,
        eventEndAt,
        eventLocation: input.eventLocation ?? null,
      })
      .returning();
    if (!row) {
      throw new Error("Failed to create club content.");
    }

    const storedContent = await storeRichTextContent({
      entityType: "club_content",
      entityId: row.id,
      fieldName: "content",
      html: input.content ?? "",
    });

    await tx
      .update(clubContents)
      .set({
        content: storedContent.plainText,
        contentStorageKey: storedContent.storageKey,
        updatedAt: new Date(),
      })
      .where(eq(clubContents.id, row.id));

    await tx.insert(clubContentLogs).values({
      contentId: row.id,
      operatorId: authorId,
      action: "create",
      oldStatus: null,
      newStatus: "draft",
      description: `创建内容：《${input.title}》`,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    });

    return row.id;
  });

  const created = await getClubContentById(contentId);
  if (!created) {
    throw new Error("Failed to load created club content.");
  }
  return created;
}

function buildUpdateDescription(
  existing: ClubContentRow,
  input: UpdateClubContentInput,
) {
  const parts: string[] = [];
  if (input.title !== undefined && input.title !== existing.title) {
    parts.push(`标题修改：《${existing.title}》 → 《${input.title}》`);
  }
  if (input.content !== undefined) {
    parts.push("正文已更新");
  }
  if (
    input.coverImage !== undefined &&
    input.coverImage !== existing.coverImage
  ) {
    parts.push("封面图已更新");
  }
  if (input.coverImages !== undefined) {
    parts.push("图集已更新");
  }
  if (
    input.recruitmentStartAt !== undefined ||
    input.recruitmentEndAt !== undefined ||
    input.registrationUrl !== undefined
  ) {
    parts.push("招新信息已更新");
  }
  if (
    input.eventStartAt !== undefined ||
    input.eventEndAt !== undefined ||
    input.eventLocation !== undefined
  ) {
    parts.push("活动信息已更新");
  }
  return parts.length > 0 ? parts.join("；") : "更新内容字段";
}

/**
 * 编辑内容。仅 draft / rejected / offline 状态可编辑，且这里不做权限校验
 * （权限由 API 层的 assertCanEditContent 负责），本函数只保证状态机正确：
 * rejected 编辑后自动回退为 draft。
 */
export async function updateClubContent(
  contentId: string,
  operatorId: string,
  input: UpdateClubContentInput,
  meta: OperationMeta = {},
): Promise<ClubContentRow> {
  const db = assertDb();
  const existing = await getClubContentById(contentId);
  if (!existing) {
    throw new ClubNotFoundError("内容不存在。");
  }
  if (!["draft", "rejected", "offline"].includes(existing.status)) {
    throw new ClubStatusConflictError("当前状态不可编辑。");
  }

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (input.title !== undefined) updates.title = input.title;
  if (input.coverImage !== undefined) updates.coverImage = input.coverImage;
  if (input.coverImages !== undefined)
    updates.coverImagesJson = input.coverImages;
  if (input.recruitmentStartAt !== undefined)
    updates.recruitmentStartAt = toDateOrNull(input.recruitmentStartAt);
  if (input.recruitmentEndAt !== undefined)
    updates.recruitmentEndAt = toDateOrNull(input.recruitmentEndAt);
  if (input.registrationUrl !== undefined)
    updates.registrationUrl = input.registrationUrl;
  if (input.eventStartAt !== undefined)
    updates.eventStartAt = toDateOrNull(input.eventStartAt);
  if (input.eventEndAt !== undefined)
    updates.eventEndAt = toDateOrNull(input.eventEndAt);
  if (input.eventLocation !== undefined)
    updates.eventLocation = input.eventLocation;

  const wasRejected = existing.status === "rejected";
  if (wasRejected) {
    updates.status = "draft";
    updates.reviewComment = null;
  }

  if (input.content !== undefined) {
    const storedContent = await storeRichTextContent({
      entityType: "club_content",
      entityId: contentId,
      fieldName: "content",
      html: input.content,
    });
    updates.content = storedContent.plainText;
    updates.contentStorageKey = storedContent.storageKey;
  }

  const description = buildUpdateDescription(existing, input);

  await db.transaction(async (tx) => {
    const rows = await tx
      .update(clubContents)
      .set(updates)
      .where(
        and(
          eq(clubContents.id, contentId),
          eq(clubContents.status, existing.status),
        ),
      )
      .returning({ id: clubContents.id });
    if (rows.length === 0) {
      throw new ClubStatusConflictError("内容状态已变更，请刷新后重试。");
    }

    await tx.insert(clubContentLogs).values({
      contentId,
      operatorId,
      action: "update",
      oldStatus: existing.status,
      newStatus: wasRejected ? "draft" : existing.status,
      description,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    });
  });

  const updated = await getClubContentById(contentId);
  if (!updated) {
    throw new Error("Failed to load updated club content.");
  }
  return updated;
}

export async function submitClubContentForReview(
  contentId: string,
  operatorId: string,
  meta: OperationMeta = {},
): Promise<void> {
  const db = assertDb();
  await db.transaction(async (tx) => {
    const rows = await tx
      .update(clubContents)
      .set({ status: "pending_review", updatedAt: new Date() })
      .where(
        and(eq(clubContents.id, contentId), eq(clubContents.status, "draft")),
      )
      .returning({ id: clubContents.id });
    if (rows.length === 0) {
      throw new ClubStatusConflictError("仅草稿状态可提交审核。");
    }

    await tx.insert(clubContentLogs).values({
      contentId,
      operatorId,
      action: "submit",
      oldStatus: "draft",
      newStatus: "pending_review",
      description: "状态：draft → pending_review",
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    });
  });
}

export async function withdrawClubContent(
  contentId: string,
  operatorId: string,
  meta: OperationMeta = {},
): Promise<void> {
  const db = assertDb();
  await db.transaction(async (tx) => {
    const rows = await tx
      .update(clubContents)
      .set({ status: "draft", updatedAt: new Date() })
      .where(
        and(
          eq(clubContents.id, contentId),
          eq(clubContents.status, "pending_review"),
        ),
      )
      .returning({ id: clubContents.id });
    if (rows.length === 0) {
      throw new ClubStatusConflictError("仅待审核状态可撤回。");
    }

    await tx.insert(clubContentLogs).values({
      contentId,
      operatorId,
      action: "withdraw",
      oldStatus: "pending_review",
      newStatus: "draft",
      description: "状态：pending_review → draft",
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    });
  });
}

export async function offlineClubContent(
  contentId: string,
  operatorId: string,
  meta: OperationMeta = {},
): Promise<void> {
  const db = assertDb();
  await db.transaction(async (tx) => {
    const rows = await tx
      .update(clubContents)
      .set({ status: "offline", updatedAt: new Date() })
      .where(
        and(
          eq(clubContents.id, contentId),
          eq(clubContents.status, "published"),
        ),
      )
      .returning({ id: clubContents.id });
    if (rows.length === 0) {
      throw new ClubStatusConflictError("仅已发布状态可下线。");
    }

    await tx.insert(clubContentLogs).values({
      contentId,
      operatorId,
      action: "offline",
      oldStatus: "published",
      newStatus: "offline",
      description: "状态：published → offline",
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    });
  });
}

export async function deleteClubContent(
  contentId: string,
  operatorId: string,
  meta: OperationMeta = {},
): Promise<void> {
  const db = assertDb();
  const existing = await getClubContentById(contentId);
  if (!existing) {
    throw new ClubNotFoundError("内容不存在。");
  }
  if (!["draft", "offline"].includes(existing.status)) {
    throw new ClubStatusConflictError("仅草稿或已下线的内容可删除。");
  }

  await db.transaction(async (tx) => {
    const rows = await tx
      .delete(clubContents)
      .where(
        and(
          eq(clubContents.id, contentId),
          eq(clubContents.status, existing.status),
        ),
      )
      .returning({ id: clubContents.id });
    if (rows.length === 0) {
      throw new ClubStatusConflictError("内容状态已变更，请刷新后重试。");
    }

    await tx.insert(clubContentLogs).values({
      contentId: null,
      operatorId,
      action: "delete",
      oldStatus: existing.status,
      newStatus: null,
      description: `删除内容：《${existing.title}》`,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    });
  });
}

// ---------------------------------------------------------------------------
// 审核（平台管理员）
// ---------------------------------------------------------------------------

export async function listContentsForReview(
  clubIdFilter?: string,
  statusFilter?: ClubContentStatus,
): Promise<ClubContentForReviewRow[]> {
  const db = assertDb();
  const conditions = [];
  if (clubIdFilter) conditions.push(eq(clubContents.clubId, clubIdFilter));
  if (statusFilter) conditions.push(eq(clubContents.status, statusFilter));

  const rows = await db
    .select({
      content: clubContents,
      clubName: clubs.name,
      clubSlug: clubs.slug,
      authorName: users.name,
    })
    .from(clubContents)
    .innerJoin(clubs, eq(clubContents.clubId, clubs.id))
    .innerJoin(users, eq(clubContents.authorId, users.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(asc(clubContents.createdAt), asc(clubContents.id));

  const hydrated = await Promise.all(
    rows.map((row) => toClubContentRow(row.content)),
  );

  return hydrated.map((content, index) => ({
    ...content,
    clubName: rows[index]!.clubName,
    clubSlug: rows[index]!.clubSlug,
    authorName: rows[index]!.authorName,
  }));
}

export async function reviewClubContent(
  contentId: string,
  action: "approve" | "reject",
  reviewerId: string,
  comment?: string,
  meta: OperationMeta = {},
): Promise<void> {
  const db = assertDb();
  await db.transaction(async (tx) => {
    const row = await tx.query.clubContents.findFirst({
      where: eq(clubContents.id, contentId),
    });
    if (!row) throw new ClubNotFoundError("内容不存在。");
    if (row.status !== "pending_review") {
      throw new ClubStatusConflictError("仅待审核的内容可审核。");
    }

    const now = new Date();
    const newStatus = action === "approve" ? "published" : "rejected";

    const updated = await tx
      .update(clubContents)
      .set({
        status: newStatus,
        reviewerId,
        reviewComment: action === "approve" ? null : (comment ?? null),
        reviewedAt: now,
        publishedAt: action === "approve" ? now : row.publishedAt,
        updatedAt: now,
      })
      .where(
        and(
          eq(clubContents.id, contentId),
          eq(clubContents.status, "pending_review"),
        ),
      )
      .returning({ id: clubContents.id });
    if (updated.length === 0) {
      throw new ClubStatusConflictError("内容状态已变更，请刷新后重试。");
    }

    await tx.insert(clubContentLogs).values({
      contentId,
      operatorId: reviewerId,
      action: action === "approve" ? "review_approve" : "review_reject",
      oldStatus: "pending_review",
      newStatus,
      description:
        action === "approve" ? "审核通过" : `审核驳回：${comment ?? ""}`,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    });
  });
}

export async function adminOfflineClubContent(
  contentId: string,
  reviewerId: string,
  comment?: string,
  meta: OperationMeta = {},
): Promise<void> {
  const db = assertDb();
  await db.transaction(async (tx) => {
    const rows = await tx
      .update(clubContents)
      .set({
        status: "offline",
        reviewerId,
        reviewComment: comment ?? "管理员强制下线",
        reviewedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(clubContents.id, contentId),
          eq(clubContents.status, "published"),
        ),
      )
      .returning({ id: clubContents.id });
    if (rows.length === 0) {
      throw new ClubStatusConflictError("仅已发布的内容可强制下线。");
    }

    await tx.insert(clubContentLogs).values({
      contentId,
      operatorId: reviewerId,
      action: "offline",
      oldStatus: "published",
      newStatus: "offline",
      description: `管理员强制下线：${comment ?? ""}`,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    });
  });
}

export async function archiveClubContent(
  contentId: string,
  operatorId: string,
  meta: OperationMeta = {},
): Promise<void> {
  const db = assertDb();
  await db.transaction(async (tx) => {
    const row = await tx.query.clubContents.findFirst({
      where: eq(clubContents.id, contentId),
    });
    if (!row) throw new ClubNotFoundError("内容不存在。");
    if (row.status !== "offline" && row.status !== "rejected") {
      throw new ClubStatusConflictError("仅已下线或已驳回的内容可归档。");
    }

    const rows = await tx
      .update(clubContents)
      .set({
        status: "archived",
        archivedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(eq(clubContents.id, contentId), eq(clubContents.status, row.status)),
      )
      .returning({ id: clubContents.id });
    if (rows.length === 0) {
      throw new ClubStatusConflictError("内容状态已变更，请刷新后重试。");
    }

    await tx.insert(clubContentLogs).values({
      contentId,
      operatorId,
      action: "archive",
      oldStatus: row.status,
      newStatus: "archived",
      description: `状态：${row.status} → archived`,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    });
  });
}

// ---------------------------------------------------------------------------
// 联系方式
// ---------------------------------------------------------------------------

export async function getClubContacts(
  clubId: string,
): Promise<ClubContactRow[]> {
  const db = assertDb();
  const rows = await db.query.clubContacts.findMany({
    where: eq(clubContacts.clubId, clubId),
    orderBy: [asc(clubContacts.displayOrder), asc(clubContacts.id)],
  });
  return rows.map(toContactRow);
}

/** 全量覆盖：先删除该社团所有旧联系方式，再插入新数据。 */
export async function upsertClubContacts(
  clubId: string,
  contacts: UpsertContactInput[],
): Promise<void> {
  const db = assertDb();
  await db.transaction(async (tx) => {
    await tx.delete(clubContacts).where(eq(clubContacts.clubId, clubId));
    if (contacts.length === 0) return;
    await tx.insert(clubContacts).values(
      contacts.map((contact, index) => ({
        clubId,
        contactType: contact.contactType,
        label: contact.label ?? null,
        value: contact.value,
        displayOrder: contact.displayOrder ?? index,
      })),
    );
  });
}

// ---------------------------------------------------------------------------
// 操作日志
// ---------------------------------------------------------------------------

export async function logContentOperation(
  contentId: string | null,
  operatorId: string,
  action: string,
  oldStatus: string | null,
  newStatus: string | null,
  description?: string,
  ipAddress?: string,
  userAgent?: string,
): Promise<void> {
  const db = assertDb();
  await db.insert(clubContentLogs).values({
    contentId,
    operatorId,
    action,
    oldStatus,
    newStatus,
    description: description ?? null,
    ipAddress: ipAddress ?? null,
    userAgent: userAgent ?? null,
  });
}
