import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";

import { clubsData } from "@/lib/data/clubs";
import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import {
  clubContacts,
  clubContentLogs,
  clubContents,
  roleAssignments,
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
} from "@/lib/storage/rich-text";
import { resolveStoredEmail } from "@/lib/security/personal-data";
import {
  ClubNotFoundError,
  ClubStatusConflictError,
  ClubValidationError,
} from "@/server/errors/club-errors";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ClubContactRow {
  id: string;
  clubSlug: string;
  contactType: ClubContactType;
  label: string | null;
  value: string;
  displayOrder: number;
}

export interface ClubContentRow {
  id: string;
  clubSlug: string;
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
  clubSlug: string;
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
  authorName: string;
  clubId: string;
  clubName: string;
}

export interface ClubAdminRow {
  id: string;
  clubSlug: string;
  userId: string;
  userName: string;
  userEmail: string;
  grantedBy: string | null;
  createdAt: Date;
}

export interface OperationMeta {
  ipAddress?: string | null;
  userAgent?: string | null;
  operatorName?: string | null;
}

export interface AuditLogMeta extends OperationMeta {
  operatorId: string;
  description?: string;
}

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
  clubSlug: string;
  contentType: ClubContentType;
  title: string;
}

export interface UpsertContactInput {
  contactType: ClubContactType;
  label?: string | null;
  value: string;
  displayOrder?: number;
}

// ---------------------------------------------------------------------------
// Constants & helpers
// ---------------------------------------------------------------------------

const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 20;

function assertDb() {
  if (isDemoDataEnabled()) {
    throw new Error("数据库未配置。");
  }
  return getDb();
}

function clampLimit(limit: number | undefined) {
  if (!limit || !Number.isFinite(limit) || limit <= 0) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.floor(limit), MAX_PAGE_SIZE);
}

function clampOffset(offset: number | undefined) {
  if (!offset || !Number.isFinite(offset) || offset < 0) return 0;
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

async function toClubContentRow(
  row: typeof clubContents.$inferSelect,
): Promise<ClubContentRow> {
  return {
    id: row.id,
    clubSlug: row.clubSlug,
    authorId: row.authorId,
    contentType: row.contentType,
    title: row.title,
    content: await resolveRichTextContent({
      entityType: "club_content", entityId: row.id,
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
    clubSlug: row.clubSlug,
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
    clubSlug: row.clubSlug,
    contactType: row.contactType,
    label: row.label,
    value: row.value,
    displayOrder: row.displayOrder,
  };
}

// ---------------------------------------------------------------------------
// 社团管理员
// ---------------------------------------------------------------------------
// 社团管理员绑定已泛化为 role_assignment（role=club_admin, scope_type=club,
// club_slug=固定社团 slug），与比赛管理员的 competition 作用域保持一致。

export async function listClubAdmins(
  clubSlug: string,
): Promise<ClubAdminRow[]> {
  const db = assertDb();
  const rows = await db
    .select({
      id: roleAssignments.id,
      clubSlug: roleAssignments.clubSlug,
      userId: roleAssignments.userId,
      grantedBy: roleAssignments.grantedBy,
      createdAt: roleAssignments.createdAt,
      userName: users.name,
      userEmail: users.email,
      userEmailCiphertext: users.emailCiphertext,
    })
    .from(roleAssignments)
    .innerJoin(users, eq(roleAssignments.userId, users.id))
    .where(
      and(
        eq(roleAssignments.scopeType, "club"),
        eq(roleAssignments.role, "club_admin"),
        eq(roleAssignments.clubSlug, clubSlug),
        isNull(roleAssignments.revokedAt),
      ),
    )
    .orderBy(desc(roleAssignments.createdAt));

  return rows.map((row) => ({
    id: row.id,
    clubSlug: row.clubSlug ?? "",
    userId: row.userId,
    userName: row.userName,
    userEmail: resolveStoredEmail({
      email: row.userEmail,
      emailCiphertext: row.userEmailCiphertext,
    }),
    grantedBy: row.grantedBy,
    createdAt: row.createdAt,
  }));
}

export interface ClubAdminCandidateUser {
  id: string;
  name: string;
  email: string;
}

/** 通过邮箱查找用户（用于绑定管理员时按邮箱查找）。 */
export async function findUserByEmail(
  email: string,
): Promise<ClubAdminCandidateUser | null> {
  const db = assertDb();
  const { hashEmailLookup } = await import("@/lib/security/personal-data");
  const normalized = email.trim().toLowerCase();
  const row = await db.query.users.findFirst({
    where: (u, { or, eq: eqFn }) =>
      or(
        eqFn(u.emailHash, hashEmailLookup(normalized)),
        eqFn(u.email, normalized),
      ),
  });
  if (!row) return null;
  return { id: row.id, name: row.name, email: resolveStoredEmail(row) };
}

/** 通过邮箱查找用户并绑定为指定社团的管理员（含审计日志，同一事务）。 */
export async function bindClubAdminByEmail(
  clubSlug: string,
  email: string,
  grantedBy: string,
  audit?: AuditLogMeta,
): Promise<ClubAdminCandidateUser> {
  const targetUser = await findUserByEmail(email);
  if (!targetUser) {
    throw new ClubNotFoundError("未找到该邮箱对应的用户，请确认对方已注册。");
  }
  await bindClubAdmin(clubSlug, targetUser.id, grantedBy, audit);
  return targetUser;
}

async function bindClubAdmin(
  clubSlug: string,
  userId: string,
  grantedBy: string,
  audit?: AuditLogMeta,
): Promise<void> {
  const db = assertDb();
  await db.transaction(async (tx) => {
    const targetUser = await tx.query.users.findFirst({
      where: eq(users.id, userId),
    });
    if (!targetUser) {
      throw new ClubNotFoundError("用户不存在。");
    }
    const existing = await tx.query.roleAssignments.findFirst({
      where: and(
        eq(roleAssignments.scopeType, "club"),
        eq(roleAssignments.role, "club_admin"),
        eq(roleAssignments.clubSlug, clubSlug),
        eq(roleAssignments.userId, userId),
        isNull(roleAssignments.revokedAt),
      ),
    });
    if (existing) return;

    await tx.insert(roleAssignments).values({
      userId,
      role: "club_admin",
      scopeType: "club",
      clubSlug,
      grantedBy,
    });

    if (audit) {
      await tx.insert(clubContentLogs).values({
        contentId: null,
        operatorId: grantedBy,
        operatorName: audit.operatorName ?? null,
        action: "admin_bind",
        oldStatus: null,
        newStatus: null,
        description:
          audit.description ??
          `绑定社团管理员：club=${clubSlug} user=${userId}`,
        ipAddress: audit.ipAddress ?? null,
        userAgent: audit.userAgent ?? null,
      });
    }
  });
}

export async function unbindClubAdmin(
  clubSlug: string,
  userId: string,
  audit?: AuditLogMeta,
): Promise<void> {
  const db = assertDb();
  await db.transaction(async (tx) => {
    const updatedRows = await tx
      .update(roleAssignments)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(roleAssignments.scopeType, "club"),
          eq(roleAssignments.role, "club_admin"),
          eq(roleAssignments.clubSlug, clubSlug),
          eq(roleAssignments.userId, userId),
          isNull(roleAssignments.revokedAt),
        ),
      )
      .returning({ id: roleAssignments.id });

    if (updatedRows.length === 0) {
      throw new ClubNotFoundError("该用户不是当前社团的有效管理员或已解绑。");
    }

    if (audit) {
      await tx.insert(clubContentLogs).values({
        contentId: null,
        operatorId: audit.operatorId,
        operatorName: audit.operatorName ?? null,
        action: "admin_unbind",
        oldStatus: null,
        newStatus: null,
        description:
          audit.description ??
          `解绑社团管理员：club=${clubSlug} user=${userId}`,
        ipAddress: audit.ipAddress ?? null,
        userAgent: audit.userAgent ?? null,
      });
    }
  });
}

// ---------------------------------------------------------------------------
// 社团内容 CRUD
// ---------------------------------------------------------------------------

export async function listClubContents(
  clubSlug: string,
  contentType?: ClubContentType,
  statusFilter?: ClubContentStatus,
): Promise<ClubContentRow[]> {
  const db = assertDb();
  const conditions = [eq(clubContents.clubSlug, clubSlug)];
  if (contentType) conditions.push(eq(clubContents.contentType, contentType));
  if (statusFilter) conditions.push(eq(clubContents.status, statusFilter));

  const rows = await db.query.clubContents.findMany({
    where: and(...conditions),
    orderBy: [desc(clubContents.updatedAt), desc(clubContents.id)],
  });
  return Promise.all(rows.map(toClubContentRow));
}

export async function listPublishedClubContents(
  clubSlug: string,
  contentType?: ClubContentType,
  limit?: number,
  offset?: number,
): Promise<ClubContentSummaryRow[]> {
  const db = assertDb();
  const conditions = [
    eq(clubContents.clubSlug, clubSlug),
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
      clubSlug: true,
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
  clubSlug: string,
  contentType?: ClubContentType,
): Promise<number> {
  const db = assertDb();
  const conditions = [
    eq(clubContents.clubSlug, clubSlug),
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

  const recruitmentStartAt = toDateOrNull(input.recruitmentStartAt) ?? null;
  const recruitmentEndAt = toDateOrNull(input.recruitmentEndAt) ?? null;
  const eventStartAt = toDateOrNull(input.eventStartAt) ?? null;
  const eventEndAt = toDateOrNull(input.eventEndAt) ?? null;

  const contentId = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(clubContents)
      .values({
        clubSlug: input.clubSlug,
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
    if (!row) throw new Error("Failed to create club content.");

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
      operatorName: meta.operatorName ?? null,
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
  if (!created) throw new Error("Failed to load created club content.");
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
  if (input.content !== undefined) parts.push("正文已更新");
  if (input.coverImage !== undefined && input.coverImage !== existing.coverImage) {
    parts.push("封面图已更新");
  }
  if (input.coverImages !== undefined) parts.push("图集已更新");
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
 * 编辑内容。仅 draft / rejected / offline 状态可编辑。
 * rejected 和 offline 编辑后自动回退为 draft。
 * 权限校验由 API 层负责，本函数只保证状态机正确。
 */
export async function updateClubContent(
  contentId: string,
  operatorId: string,
  input: UpdateClubContentInput,
  meta: OperationMeta = {},
): Promise<ClubContentRow> {
  const db = assertDb();
  const existing = await getClubContentById(contentId);
  if (!existing) throw new ClubNotFoundError("内容不存在。");
  if (!["draft", "rejected", "offline"].includes(existing.status)) {
    throw new ClubStatusConflictError("当前状态不可编辑。");
  }

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (input.title !== undefined) updates.title = input.title;
  if (input.coverImage !== undefined) updates.coverImage = input.coverImage;
  if (input.coverImages !== undefined) updates.coverImagesJson = input.coverImages;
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

  // rejected 或 offline 编辑后一律回 draft；只有 draft 可提交审核
  const wasEditable =
    existing.status === "rejected" || existing.status === "offline";
  if (wasEditable) {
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
      operatorName: meta.operatorName ?? null,
      action: "update",
      oldStatus: existing.status,
      newStatus: wasEditable ? "draft" : existing.status,
      description,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    });
  });

  const updated = await getClubContentById(contentId);
  if (!updated) throw new Error("Failed to load updated club content.");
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
      operatorName: meta.operatorName ?? null,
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
      operatorName: meta.operatorName ?? null,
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
      operatorName: meta.operatorName ?? null,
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
  if (!existing) throw new ClubNotFoundError("内容不存在。");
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
      operatorName: meta.operatorName ?? null,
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
  clubSlugFilter?: string,
  statusFilter?: ClubContentStatus,
): Promise<ClubContentForReviewRow[]> {
  const db = assertDb();
  const conditions = [];
  if (clubSlugFilter)
    conditions.push(eq(clubContents.clubSlug, clubSlugFilter));
  if (statusFilter) conditions.push(eq(clubContents.status, statusFilter));

  const rows = await db
    .select({
      content: clubContents,
      authorName: users.name,
    })
    .from(clubContents)
    .innerJoin(users, eq(clubContents.authorId, users.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(asc(clubContents.createdAt), asc(clubContents.id));

  const hydrated = await Promise.all(
    rows.map((row) => toClubContentRow(row.content)),
  );

  const clubNameBySlug = new Map(clubsData.map((club) => [club.id, club.name]));

  return hydrated.map((content, index) => ({
    ...content,
    authorName: rows[index]!.authorName,
    clubId: content.clubSlug,
    clubName: clubNameBySlug.get(content.clubSlug) ?? content.clubSlug,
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
      operatorName: meta.operatorName ?? null,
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
      operatorName: meta.operatorName ?? null,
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
      .set({ status: "archived", archivedAt: new Date(), updatedAt: new Date() })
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
      operatorName: meta.operatorName ?? null,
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
  clubSlug: string,
): Promise<ClubContactRow[]> {
  const db = assertDb();
  const rows = await db.query.clubContacts.findMany({
    where: eq(clubContacts.clubSlug, clubSlug),
    orderBy: [asc(clubContacts.displayOrder), asc(clubContacts.id)],
  });
  return rows.map(toContactRow);
}

/** 全量覆盖：先删除该社团所有旧联系方式，再插入新数据（含审计日志，同一事务）。 */
export async function upsertClubContacts(
  clubSlug: string,
  contacts: UpsertContactInput[],
  audit?: AuditLogMeta,
): Promise<void> {
  const db = assertDb();
  await db.transaction(async (tx) => {
    await tx.delete(clubContacts).where(eq(clubContacts.clubSlug, clubSlug));
    if (contacts.length > 0) {
      await tx.insert(clubContacts).values(
        contacts.map((contact, index) => ({
          clubSlug,
          contactType: contact.contactType,
          label: contact.label ?? null,
          value: contact.value,
          displayOrder: contact.displayOrder ?? index,
        })),
      );
    }

    if (audit) {
      await tx.insert(clubContentLogs).values({
        contentId: null,
        operatorId: audit.operatorId,
        operatorName: audit.operatorName ?? null,
        action: "contacts_update",
        oldStatus: null,
        newStatus: null,
        description:
          audit.description ??
          `覆盖社团联系方式：club=${clubSlug} count=${contacts.length}`,
        ipAddress: audit.ipAddress ?? null,
        userAgent: audit.userAgent ?? null,
      });
    }
  });
}

// ---------------------------------------------------------------------------
// 操作日志（供路由层直接调用的管理员操作日志，如绑定/解绑管理员）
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
  operatorName?: string,
): Promise<void> {
  const db = assertDb();
  await db.insert(clubContentLogs).values({
    contentId,
    operatorId,
    operatorName: operatorName ?? null,
    action,
    oldStatus,
    newStatus,
    description: description ?? null,
    ipAddress: ipAddress ?? null,
    userAgent: userAgent ?? null,
  });
}
