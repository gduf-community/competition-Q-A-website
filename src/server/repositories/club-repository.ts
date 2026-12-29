import type { ClubContactRow, ClubContentRow, ClubContentSummaryRow, ClubAdminRow, ClubAdminCandidateUser } from "@/lib/contracts/clubs";
export type { ClubContactRow, ClubContentRow, ClubContentSummaryRow, ClubContentForReviewRow, ClubAdminRow, ClubAdminCandidateUser } from "@/lib/contracts/clubs";
import { and, asc, desc, eq, gt, or, isNull, sql, getTableColumns } from "drizzle-orm";

import { clubsData } from "@/lib/data/clubs";
import { getDb } from "@/lib/db/client";
import { getAdminUserById } from "@/server/repositories/user-repository";
import { isDemoDataEnabled } from "@/lib/db/config";
import {
  clubContacts,
  clubContentLogs,
  clubContents,
  eventLogs,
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
  type StoredRichTextContent,
} from "@/lib/storage/rich-text";
import { resolveStoredEmail } from "@/lib/security/personal-data";
import {
  ClubNotFoundError,
  ClubStatusConflictError,
  ClubValidationError,
  ClubForbiddenError,
} from "@/server/errors/club-errors";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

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
  expectedRevision?: number;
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
  commandId?: string;
  creationHash?: string;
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
const MAX_CLUB_COLLECTION_SIZE = 1000;
const MAX_CLUB_CONTACTS = 50;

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
    revision: row.revision,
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
  row: Omit<typeof clubContents.$inferSelect, "content" | "contentStorageKey">,
): ClubContentSummaryRow {
  return {
    id: row.id,
    clubSlug: row.clubSlug,
    contentType: row.contentType,
    title: row.title,
    coverImage: row.coverImage,
    coverImages: row.coverImagesJson ?? [],
    status: row.status,
    revision: row.revision,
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
    .orderBy(desc(roleAssignments.createdAt))
    .limit(MAX_CLUB_COLLECTION_SIZE + 1);

  if (rows.length > MAX_CLUB_COLLECTION_SIZE) {
    throw new ClubValidationError("社团管理员数量超过1000人，无法返回完整列表。", "COLLECTION_LIMIT_EXCEEDED", 413);
  }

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

export async function bindClubAdmin(
  clubSlug: string,
  userId: string,
  grantedBy: string,
  audit?: AuditLogMeta,
  command?: { action: "grant" | "revoke"; expectedAssignmentId: string | null; expiresAt?: string | null },
) {
  if (!command) throw new ClubValidationError("请在统一用户管理提交带赋权 ID 的社团命令。", "ASSIGNMENT_ENTRY_RETIRED", 410);
  if (!clubsData.some(club => club.id === clubSlug)) throw new ClubNotFoundError("社团不存在。");
  if (command?.expiresAt && new Date(command.expiresAt).getTime() <= Date.now()) throw new ClubValidationError("授权到期时间必须在未来。");
  const db = assertDb();
  return db.transaction(async (tx) => {
    // Serialize changes for this user's assignment set, including the no-grant case.
    const lockedUsers = await tx.select().from(users).where(or(eq(users.id, userId), eq(users.id, grantedBy))).orderBy(asc(users.id)).for("update");
    await assertCurrentClubWriteAuthorization(tx, grantedBy, clubSlug, "grant");
    const targetUser = lockedUsers.find(user => user.id === userId);
    if (!targetUser) {
      throw new ClubNotFoundError("用户不存在。");
    }
    const before = await getAdminUserById(userId, tx);
    if (command.action === "grant" && before?.primaryRole === "teacher_user") {
      throw new ClubValidationError("教师账号不能授予社团管理权限。");
    }
    const existing = await tx.query.roleAssignments.findFirst({
      where: and(
        eq(roleAssignments.scopeType, "club"),
        eq(roleAssignments.role, "club_admin"),
        eq(roleAssignments.clubSlug, clubSlug),
        eq(roleAssignments.userId, userId),
        isNull(roleAssignments.revokedAt),
        or(isNull(roleAssignments.expiresAt), gt(roleAssignments.expiresAt, new Date())),
      ),
    });
    if (command && (existing?.id ?? null) !== command.expectedAssignmentId) throw new ClubStatusConflictError("授权已变更，请刷新后重试。");
    if (command?.action === "revoke" && !existing) {
      const snapshot = await getAdminUserById(userId, tx);
      if (!snapshot || snapshot.roleAssignments.length > 1000) throw new ClubValidationError("用户赋权超过1000项，请先整理后重试。", "COLLECTION_LIMIT_EXCEEDED", 413);
      return snapshot;
    }

    if (existing) {
      await tx.update(roleAssignments).set(command?.action === "revoke" ? { revokedAt: new Date() } : { expiresAt: command?.expiresAt ? new Date(command.expiresAt) : null }).where(eq(roleAssignments.id, existing.id));
    } else {
      // An explicit grant replaces expired assignments without reviving their history.
      await tx.update(roleAssignments).set({ revokedAt: new Date() }).where(and(eq(roleAssignments.userId, userId), eq(roleAssignments.scopeType, "club"), eq(roleAssignments.clubSlug, clubSlug), isNull(roleAssignments.revokedAt)));
      await tx.insert(roleAssignments).values({
      userId,
      role: "club_admin",
      scopeType: "club",
      clubSlug,
      grantedBy,
      expiresAt: command?.expiresAt ? new Date(command.expiresAt) : null,
    });
    }

    if (audit) {
      await tx.insert(clubContentLogs).values({
        contentId: null,
        operatorId: grantedBy,
        operatorName: audit.operatorName ?? null,
        action: command?.action === "revoke" ? "admin_unbind" : "admin_bind",
        oldStatus: null,
        newStatus: null,
        description:
          audit.description ??
          `社团授权 ${command?.action ?? "grant"}：club=${clubSlug} user=${userId} previous=${existing?.id ?? "none"}`,
        ipAddress: audit.ipAddress ?? null,
        userAgent: audit.userAgent ?? null,
      });
    }
    await assertCurrentClubWriteAuthorization(tx, grantedBy, clubSlug, "grant");
    const snapshot = await getAdminUserById(userId, tx);
    if (!snapshot || snapshot.roleAssignments.length > 1000) throw new ClubValidationError("用户赋权超过1000项，请先整理后重试。", "COLLECTION_LIMIT_EXCEEDED", 413);
    await tx.insert(eventLogs).values({
      userId: grantedBy, eventType: "admin.user.updated", targetType: "user", targetId: userId, sourcePage: "/api/admin/users/[id]",
      metadataJson: { method: "PATCH", fromStatus: targetUser.status, toStatus: snapshot.status,
        fromRoles: before?.roleAssignments.map(item => item.role) ?? [], toRoles: snapshot.roleAssignments.map(item => item.role) },
    });
    return snapshot;
  });
}

export async function unbindClubAdmin(...args: unknown[]): Promise<void> {
  void args;
  throw new ClubValidationError("请在统一用户管理提交带赋权 ID 的撤销命令。", "ASSIGNMENT_ENTRY_RETIRED", 410);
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
    limit: MAX_CLUB_COLLECTION_SIZE + 1,
  });
  if (rows.length > MAX_CLUB_COLLECTION_SIZE) {
    throw new ClubValidationError("社团内容数量超过1000条，请缩小筛选范围。", "COLLECTION_LIMIT_EXCEEDED", 413);
  }
  return Promise.all(rows.map(toClubContentRow));
}

export async function listManagedClubContentSummaries(clubSlug: string, contentType?: ClubContentType, statusFilter?: ClubContentStatus) {
  const rows = await assertDb().query.clubContents.findMany({
    columns: { content: false, contentStorageKey: false },
    where: and(eq(clubContents.clubSlug, clubSlug), contentType ? eq(clubContents.contentType, contentType) : undefined,
      statusFilter ? eq(clubContents.status, statusFilter) : undefined),
    orderBy: [desc(clubContents.updatedAt), desc(clubContents.id)], limit: MAX_CLUB_COLLECTION_SIZE + 1,
  });
  if (rows.length > MAX_CLUB_COLLECTION_SIZE) throw new ClubValidationError("社团内容数量超过1000条，请缩小筛选范围。", "COLLECTION_LIMIT_EXCEEDED", 413);
  return rows.map(row => ({ ...toClubContentSummaryRow(row), reviewComment: row.reviewComment }));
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
      revision: true,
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

export async function countPublishedClubContentsByType(clubSlug: string) {
  const rows = await assertDb().select({
    type: clubContents.contentType, total: sql<number>`count(*)::int`,
  }).from(clubContents).where(and(
    eq(clubContents.clubSlug, clubSlug), eq(clubContents.status, "published"),
  )).groupBy(clubContents.contentType);
  const counts: Record<ClubContentType, number> = {
    recruitment: 0, activity: 0, announcement: 0, event_summary: 0,
  };
  for (const row of rows) counts[row.type] = row.total;
  return counts;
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

export async function createClubContentRecord(
  id: string,
  authorId: string,
  input: Omit<CreateClubContentInput, "content"> & { content: StoredRichTextContent },
  meta: OperationMeta = {},
): Promise<ClubContentRow> {
  const db = assertDb();

  const recruitmentStartAt = toDateOrNull(input.recruitmentStartAt) ?? null;
  const recruitmentEndAt = toDateOrNull(input.recruitmentEndAt) ?? null;
  const eventStartAt = toDateOrNull(input.eventStartAt) ?? null;
  const eventEndAt = toDateOrNull(input.eventEndAt) ?? null;

  const created = await db.transaction(async (tx) => {
    await assertCurrentClubWriteAuthorization(tx, authorId, input.clubSlug, "save");
    const [row] = await tx
      .insert(clubContents)
      .values({
        id,
        clubSlug: input.clubSlug,
        authorId,
        contentType: input.contentType,
        title: input.title,
        content: input.content.plainText,
        contentStorageKey: input.content.storageKey,
        coverImage: input.coverImage ?? null,
        coverImagesJson: input.coverImages ?? [],
        status: "draft",
        creationHash: input.creationHash,
        recruitmentStartAt,
        recruitmentEndAt,
        registrationUrl: input.registrationUrl ?? null,
        eventStartAt,
        eventEndAt,
        eventLocation: input.eventLocation ?? null,
      })
      .returning();
    if (!row) throw new Error("Failed to create club content.");

    await tx.insert(clubContentLogs).values({
      contentId: row.id,
      operatorId: authorId,
      operatorName: meta.operatorName ?? null,
      action: "create",
      oldStatus: null,
      newStatus: "draft",
      newRevision: 1,
      description: `创建内容：《${input.title}》`,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    });

    await assertCurrentClubWriteAuthorization(tx, authorId, input.clubSlug, "save");
    return row;
  });
  return toClubContentRow(created);
}

function buildUpdateDescription(
  existing: Pick<ClubContentRow, "title" | "coverImage">,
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

type ClubTransaction = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

/** Check persisted grants at commit time; share-lock grants against concurrent revocation. */
async function assertCurrentClubWriteAuthorization(tx: ClubTransaction, userId: string, clubSlug: string, action: string) {
  const [user] = await tx.select({ status: users.status }).from(users).where(eq(users.id, userId)).for("update");
  if (!user || user.status !== "active") throw new ClubForbiddenError();
  const grants = await tx.select().from(roleAssignments).where(and(eq(roleAssignments.userId, userId), isNull(roleAssignments.revokedAt))).for("share");
  const now = Date.now();
  const active = grants.filter(g => !g.expiresAt || g.expiresAt.getTime() > now);
  const platform = active.some(g => g.scopeType === "global" && ["super_admin", "temporary_admin"].includes(g.role));
  const governance = active.some(g => g.scopeType === "global" && g.role === "business_admin");
  const scoped = active.some(g => g.scopeType === "club" && g.role === "club_admin" && g.clubSlug === clubSlug);
  if (!(platform || (action === "offline" && governance) || (!["archive", "grant"].includes(action) && scoped))) throw new ClubForbiddenError("社团授权已撤销或到期。");
}

export async function changeClubContentStatusRecord(
  contentId: string, clubSlug: string, expectedRevision: number,
  action: "publish" | "offline" | "delete" | "archive", operatorId: string, meta: OperationMeta = {},
) {
  const db = assertDb();
  const committed = await db.transaction(async tx => {
    const [row] = await tx.select().from(clubContents).where(and(eq(clubContents.id, contentId), eq(clubContents.clubSlug, clubSlug))).for("update");
    if (!row) throw new ClubNotFoundError("内容不存在。");
    await assertCurrentClubWriteAuthorization(tx, operatorId, clubSlug, action);
    // Only an exact immediately preceding publish can be retried after a lost response.
    if (action === "publish" && row.status === "published" && row.revision === expectedRevision + 1) {
      const prior = await tx.query.clubContentLogs.findFirst({ where: and(eq(clubContentLogs.contentId, contentId), eq(clubContentLogs.operatorId, operatorId), eq(clubContentLogs.action, "publish"), eq(clubContentLogs.oldRevision, expectedRevision), eq(clubContentLogs.newRevision, row.revision)) });
      if (prior) return row;
    }
    if (row.revision !== expectedRevision) throw new ClubStatusConflictError();
    const allowed = action === "publish" ? ["draft", "offline"] : action === "offline" ? ["published"] : action === "delete" ? ["draft", "offline"] : ["offline"];
    if (!allowed.includes(row.status)) throw new ClubStatusConflictError("当前状态不允许此操作。");
    const next = action === "publish" ? "published" : action === "archive" ? "archived" : "offline";
    let updated = row;
    if (action === "delete") {
      await tx.delete(clubContents).where(and(eq(clubContents.id, contentId), eq(clubContents.clubSlug, clubSlug), eq(clubContents.revision, expectedRevision)));
    } else {
      [updated] = await tx.update(clubContents).set({ status: next, revision: expectedRevision + 1, updatedAt: new Date(), ...(action === "publish" ? { publishedAt: row.publishedAt ?? new Date() } : {}), ...(action === "archive" ? { archivedAt: new Date() } : {}) }).where(and(eq(clubContents.id, contentId), eq(clubContents.clubSlug, clubSlug), eq(clubContents.revision, expectedRevision))).returning();
    }
    await tx.insert(clubContentLogs).values({ contentId: action === "delete" ? null : contentId, operatorId, operatorName: meta.operatorName, action, oldStatus: row.status, newStatus: action === "delete" ? null : next, oldRevision: expectedRevision, newRevision: expectedRevision + 1, description: `${action}: club=${clubSlug} content=${contentId}`, ipAddress: meta.ipAddress, userAgent: meta.userAgent });
    await assertCurrentClubWriteAuthorization(tx, operatorId, clubSlug, action);
    return updated;
  });
  return action === "delete" ? { id: contentId } : toClubContentRow(committed);
}

// Compatibility exports cannot write old review states, even outside HTTP.
async function retiredClubCommand(...args: unknown[]): Promise<void> {
  void args;
  throw new ClubValidationError("社团审核流程已退役，请使用带版本的后台命令。", "WORKFLOW_RETIRED", 410);
}
export const submitClubContentForReview = retiredClubCommand;
export const withdrawClubContent = retiredClubCommand;
export const reviewClubContent = retiredClubCommand;
export const offlineClubContent = retiredClubCommand;
export const adminOfflineClubContent = retiredClubCommand;
export const archiveClubContent = retiredClubCommand;
export const deleteClubContent = retiredClubCommand;

/**
 * 编辑 draft / published / offline 内容，保留状态与首次发布时间。
 * 权限及存储编排由 club-content-service 负责，本函数检查状态与行版本并原子记录日志。
 */
export async function updateClubContentRecord(
  contentId: string,
  baseline: { clubSlug: string; status: ClubContentStatus; revision: number; version: string },
  operatorId: string,
  input: Omit<UpdateClubContentInput, "content"> & { content?: StoredRichTextContent },
  meta: OperationMeta = {},
): Promise<ClubContentRow> {
  const db = assertDb();
  const existing = await getClubContentWriteState(contentId);
  if (!existing) throw new ClubNotFoundError("内容不存在。");
  if (!["draft", "published", "offline"].includes(existing.status)) {
    throw new ClubStatusConflictError("当前状态不可编辑。");
  }

  const updates: Record<string, unknown> = { updatedAt: new Date(), revision: sql`${clubContents.revision} + 1` };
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

  if (input.content !== undefined) {
    updates.content = input.content.plainText;
    updates.contentStorageKey = input.content.storageKey;
  }

  const description = buildUpdateDescription(existing, { ...input, content: input.content?.html });

  const committed = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(clubContents).where(eq(clubContents.id, contentId)).for("update");
    if (!locked || locked.clubSlug !== baseline.clubSlug || locked.revision !== baseline.revision || locked.status !== baseline.status) throw new ClubStatusConflictError();
    await assertCurrentClubWriteAuthorization(tx, operatorId, baseline.clubSlug, "save");
    const rows = await tx
      .update(clubContents)
      .set(updates)
      .where(
        and(
          eq(clubContents.id, contentId),
          eq(clubContents.clubSlug, baseline.clubSlug),
          eq(clubContents.revision, baseline.revision),
          eq(clubContents.status, baseline.status),
          sql`xmin::text = ${baseline.version}`,
        ),
      )
      .returning();
    if (rows.length === 0) {
      throw new ClubStatusConflictError("内容状态已变更，请刷新后重试。");
    }

    await tx.insert(clubContentLogs).values({
      contentId,
      operatorId,
      operatorName: meta.operatorName ?? null,
      action: "update",
      oldStatus: existing.status,
      newStatus: existing.status,
      oldRevision: baseline.revision,
      newRevision: baseline.revision + 1,
      description,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    });
    await assertCurrentClubWriteAuthorization(tx, operatorId, baseline.clubSlug, "save");
    return rows[0];
  });
  // Hydrate the row this command committed, never a later writer's revision.
  return toClubContentRow(committed);
}

export async function listContentsForReview(
  clubSlugFilter?: string,
  statusFilter?: ClubContentStatus,
) {
  const db = assertDb();
  const conditions = [];
  if (clubSlugFilter)
    conditions.push(eq(clubContents.clubSlug, clubSlugFilter));
  if (statusFilter) conditions.push(eq(clubContents.status, statusFilter));

  const rows = await db
    .select({
      content: { ...getTableColumns(clubContents), content: sql<string>`''`, contentStorageKey: sql<null>`NULL` },
      authorName: users.name,
    })
    .from(clubContents)
    .innerJoin(users, eq(clubContents.authorId, users.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(asc(clubContents.createdAt), asc(clubContents.id))
    .limit(MAX_CLUB_COLLECTION_SIZE + 1);

  if (rows.length > MAX_CLUB_COLLECTION_SIZE) {
    throw new ClubValidationError("社团治理内容数量超过1000条，请缩小筛选范围。", "COLLECTION_LIMIT_EXCEEDED", 413);
  }

  const clubNameBySlug = new Map(clubsData.map((club) => [club.id, club.name]));

  return rows.map(({content, authorName}) => ({
    ...toClubContentSummaryRow(content), reviewComment: content.reviewComment, authorName,
    clubId: content.clubSlug, clubName: clubNameBySlug.get(content.clubSlug) ?? content.clubSlug,
  }));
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
    limit: MAX_CLUB_CONTACTS + 1,
  });
  if (rows.length > MAX_CLUB_CONTACTS) {
    throw new ClubValidationError("社团联系方式超过50条，请联系管理员整理后重试。", "COLLECTION_LIMIT_EXCEEDED", 413);
  }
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

export async function getClubContentWriteState(id: string) {
  const [row] = await assertDb().select({ ...getTableColumns(clubContents), version: sql<string>`xmin::text` }).from(clubContents).where(eq(clubContents.id, id));
  return row;
}
