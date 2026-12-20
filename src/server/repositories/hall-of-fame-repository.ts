import type { HallOfFameStatus, HallOfFameRow } from "@/lib/contracts/profiles";
export type { HallOfFameStatus, HallOfFameRow } from "@/lib/contracts/profiles";
import { and, asc, eq, or, sql } from "drizzle-orm";

import type { AdminHallOfFameEntry, HallOfFameCandidate, HallOfFameErrorCode, HallOfFameInviteRequestPayload } from "@/lib/contracts/hall-of-fame";
import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { hallOfFameAuditLogs, hallOfFameEntries, hallOfFameMilestones, users } from "@/lib/db/schema";
import { hashEmailLookup } from "@/lib/security/personal-data";
import { sanitizeOptionalText, sanitizePlainText } from "@/lib/security/text-sanitize";
import { normalizeUploadPublicUrl } from "@/lib/storage/public-url";

export class HallOfFameInvitationError extends Error {
  constructor(readonly code: HallOfFameErrorCode, message: string) {
    super(message);
  }
}

export interface UpdateHallOfFameInput {
  tag?: string;
  bio?: string;
  adminBio?: string | null;
  honorTitle?: string | null;
  awardProject?: string | null;
  status?: HallOfFameStatus;
  displayOrder?: number;
}

type ContractField<K extends keyof AdminHallOfFameEntry> = Exclude<
  AdminHallOfFameEntry[K],
  undefined
>;

export type HallOfFameLevel = ContractField<"level">;
export type HallOfFameMemberStatus = ContractField<"memberStatus">;
export type HallOfFamePhotoStatus = ContractField<"photoStatus">;

/**
 * 管理端读取的过渡行：在旧 HallOfFameRow 上追加 A1 展示快照字段。
 * 类型取自 #187 C0 合同；私有 portrait/pendingPortrait key 不进入该行，
 * 正式 URL/预览由 A3 生成。publicConsentAt 在仓储层保留 Date，HTTP 序列化为 ISO。
 */
export interface HallOfFameAdminRow extends HallOfFameRow {
  level: HallOfFameLevel;
  memberStatus: HallOfFameMemberStatus;
  displayName: ContractField<"displayName">;
  displayGrade: ContractField<"displayGrade">;
  displayCollege: ContractField<"displayCollege">;
  displayMajor: ContractField<"displayMajor">;
  memberNumber: ContractField<"memberNumber">;
  honorTitle: ContractField<"honorTitle">;
  awardProject: ContractField<"awardProject">;
  publicConsentAt: Date | null;
  revision: ContractField<"revision">;
  photoStatus: HallOfFamePhotoStatus;
}

function normalizeLevel(level: number | null): HallOfFameLevel {
  return level === 1 || level === 2 || level === 3 ? level : null;
}

function resolvePhotoStatus(row: {
  portraitKey: string | null;
  pendingPortraitKey: string | null;
}): HallOfFamePhotoStatus {
  if (row.pendingPortraitKey) return "pending";
  if (row.portraitKey) return "published";
  return "unsubmitted";
}

function assertDb() {
  if (isDemoDataEnabled()) {
    throw new Error("Database is not configured.");
  }
  return getDb();
}

const showcaseInvitationStatuses = new Set<HallOfFameStatus>([
  "invited",
  "candidate",
  "active",
]);

async function enrichRow(
  row: typeof hallOfFameEntries.$inferSelect,
): Promise<HallOfFameAdminRow> {
  const db = getDb();
  const userRow = await db.query.users.findFirst({
    where: eq(users.id, row.userId),
  });

  return {
    id: row.id,
    userId: row.userId,
    userName: userRow?.name ?? "",
    userImage: normalizeUploadPublicUrl(userRow?.image ?? null),
    college: userRow?.college ?? null,
    tag: row.tag,
    bio: row.bio,
    adminBio: row.adminBio,
    status: row.status,
    displayOrder: row.displayOrder,
    level: normalizeLevel(row.level),
    memberStatus: row.memberStatus,
    displayName: row.displayName,
    displayGrade: row.displayGrade,
    displayCollege: row.displayCollege,
    displayMajor: row.displayMajor,
    memberNumber: row.memberNumber,
    honorTitle: row.honorTitle,
    awardProject: row.awardProject,
    publicConsentAt: row.publicConsentAt,
    revision: row.revision,
    photoStatus: resolvePhotoStatus(row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listAllAdmin(): Promise<HallOfFameAdminRow[]> {
  const db = assertDb();
  const rows = await db.query.hallOfFameEntries.findMany({
    orderBy: asc(hallOfFameEntries.displayOrder),
  });
  return Promise.all(rows.map(enrichRow));
}

export async function getOneAdmin(id: string): Promise<HallOfFameAdminRow | null> {
  const db = assertDb();
  const row = await db.query.hallOfFameEntries.findFirst({
    where: eq(hallOfFameEntries.id, id),
  });
  return row ? enrichRow(row) : null;
}

export async function searchHallOfFameCandidates(name: string): Promise<HallOfFameCandidate[]> {
  // LIKE treats the input as a literal prefix, even when it contains %, _ or !.
  const prefix = name.replace(/[!%_]/g, "!$&") + "%";
  return assertDb().select({
    id: users.id,
    name: users.name,
    grade: users.grade,
    college: users.college,
    major: users.major,
    alreadyInvited: sql<boolean>`${hallOfFameEntries.id} IS NOT NULL`,
  }).from(users)
    .leftJoin(hallOfFameEntries, eq(hallOfFameEntries.userId, users.id))
    .where(and(eq(users.status, "active"), sql`${users.name} LIKE ${prefix} ESCAPE '!'`))
    .orderBy(sql`CASE WHEN ${users.name} = ${name} THEN 0 ELSE 1 END`, asc(users.name), asc(users.id))
    .limit(20);
}

export async function createHallOfFameEntry(
  input: HallOfFameInviteRequestPayload,
  actorId: string,
): Promise<AdminHallOfFameEntry> {
  const invite = "userId" in input ? input : null;
  const legacy = "email" in input ? input : null;
  const reason = invite ? sanitizePlainText(invite.inductionReason).trim() : null;
  const tag = sanitizePlainText(input.tag ?? "", { allowNewline: false }).trim();
  const honorTitle = sanitizeOptionalText(invite?.honorTitle, { emptyToNull: true });
  const awardProject = sanitizeOptionalText(invite?.awardProject, { emptyToNull: true });
  if (invite && !reason) throw new HallOfFameInvitationError("INVALID_INPUT", "请填写有效的入选理由。");
  if (legacy?.status === "candidate" && !tag) {
    throw new HallOfFameInvitationError("INVALID_INPUT", "待审条目需要名人堂标签。");
  }

  const target = "userId" in input
    ? eq(users.id, input.userId)
    : or(eq(users.emailHash, hashEmailLookup(input.email)), eq(users.email, input.email));

  // 成员条目、首条履历和邀请审计一起提交，避免重复邀请产生孤立履历。
  return assertDb().transaction(async (tx) => {
    const matches = await tx.select({
      id: users.id, name: users.name, grade: users.grade, college: users.college, major: users.major,
    }).from(users).where(and(eq(users.status, "active"), target)).orderBy(asc(users.id)).limit(2).for("share");
    if (matches.length !== 1) throw new HallOfFameInvitationError("NOT_FOUND", "未找到可邀请的唯一有效账号。");
    const [user] = matches;
    const [entry] = await tx.insert(hallOfFameEntries).values({
      userId: user.id,
      tag,
      bio: sanitizeOptionalText(legacy?.bio, { emptyToNull: true }) ?? "",
      adminBio: sanitizeOptionalText(legacy?.adminBio, { emptyToNull: true }) ?? null,
      status: legacy?.status ?? "invited",
      displayOrder: legacy?.displayOrder ?? 0,
      createdBy: actorId,
      level: invite?.level,
      memberStatus: invite?.memberStatus,
      displayName: user.name,
      displayGrade: user.grade,
      displayCollege: user.college,
      displayMajor: user.major,
      memberNumber: invite?.memberNumber ?? null,
      honorTitle,
      awardProject,
    }).onConflictDoNothing({ target: hallOfFameEntries.userId }).returning();
    if (!entry) throw new HallOfFameInvitationError("ALREADY_INVITED", "该账号已有名人堂记录。");

    if (invite && reason) {
      await tx.insert(hallOfFameMilestones).values({
        entryId: entry.id, eventType: "inducted", toLevel: invite.level,
        achievementYear: invite.achievementYear, eventYear: invite.eventYear, reason, createdBy: actorId,
      });
    }
    await tx.insert(hallOfFameAuditLogs).values({
      entryId: entry.id, entryUserId: user.id, actorId, action: "invite",
      after: { status: entry.status, level: entry.level, memberStatus: entry.memberStatus },
    });

    return {
      id: entry.id, userId: entry.userId, userName: user.name, college: user.college, tag: entry.tag,
      displayName: entry.displayName, displayGrade: entry.displayGrade,
      displayCollege: entry.displayCollege, displayMajor: entry.displayMajor,
      memberNumber: entry.memberNumber,
      honorTitle: entry.honorTitle, awardProject: entry.awardProject,
      bio: entry.bio, adminBio: entry.adminBio, status: entry.status, level: normalizeLevel(entry.level),
      memberStatus: entry.memberStatus, photoStatus: "unsubmitted", displayOrder: entry.displayOrder,
      revision: entry.revision, updatedAt: entry.updatedAt.toISOString(),
    };
  });
}

export async function updateHallOfFameEntry(
  id: string,
  input: UpdateHallOfFameInput,
): Promise<HallOfFameAdminRow> {
  const db = assertDb();
  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (input.tag !== undefined) updates.tag = input.tag;
  if (input.bio !== undefined) updates.bio = input.bio;
  if (input.adminBio !== undefined) updates.adminBio = input.adminBio;
  if (input.honorTitle !== undefined) updates.honorTitle = input.honorTitle;
  if (input.awardProject !== undefined) updates.awardProject = input.awardProject;
  if (input.status !== undefined) updates.status = input.status;
  if (input.displayOrder !== undefined) updates.displayOrder = input.displayOrder;

  const [row] = await db
    .update(hallOfFameEntries)
    .set(updates)
    .where(eq(hallOfFameEntries.id, id))
    .returning();

  if (!row) {
    throw new Error("Hall of fame entry not found.");
  }

  return enrichRow(row);
}

export async function deleteHallOfFameEntry(id: string): Promise<void> {
  const db = assertDb();
  const [row] = await db
    .delete(hallOfFameEntries)
    .where(eq(hallOfFameEntries.id, id))
    .returning({ id: hallOfFameEntries.id });

  if (!row) {
    throw new Error("Hall of fame entry not found.");
  }
}

export async function withdrawHallOfFameApplication(userId: string): Promise<void> {
  const db = assertDb();
  const row = await db.query.hallOfFameEntries.findFirst({
    where: eq(hallOfFameEntries.userId, userId),
  });

  if (!row) {
    throw new Error("名人堂申请不存在。");
  }

  await db.delete(hallOfFameEntries).where(eq(hallOfFameEntries.id, row.id));
}

export async function listActive(): Promise<HallOfFameRow[]> {
  const db = assertDb();
  const rows = await db.select({
    id: hallOfFameEntries.id,
    userId: hallOfFameEntries.userId,
    userName: users.name,
    userImage: users.image,
    college: users.college,
    tag: hallOfFameEntries.tag,
    bio: hallOfFameEntries.bio,
    adminBio: hallOfFameEntries.adminBio,
    status: hallOfFameEntries.status,
    displayOrder: hallOfFameEntries.displayOrder,
    createdAt: hallOfFameEntries.createdAt,
    updatedAt: hallOfFameEntries.updatedAt,
  }).from(hallOfFameEntries)
    .leftJoin(users, eq(users.id, hallOfFameEntries.userId))
    .where(eq(hallOfFameEntries.status, "active"))
    .orderBy(asc(hallOfFameEntries.displayOrder));
  return rows.map(row => ({ ...row, userName: row.userName ?? "", userImage: normalizeUploadPublicUrl(row.userImage) }));
}

export async function getForUser(
  userId: string,
): Promise<HallOfFameRow | null> {
  const db = assertDb();
  const row = await db.query.hallOfFameEntries.findFirst({
    where: eq(hallOfFameEntries.userId, userId),
  });
  return row ? enrichRow(row) : null;
}

export function canContributeShowcase(status?: HallOfFameStatus | null) {
  return Boolean(status && showcaseInvitationStatuses.has(status));
}

export async function getShowcaseInvitationForUser(
  userId: string,
): Promise<HallOfFameRow | null> {
  const row = await getForUser(userId);
  if (!row) {
    return null;
  }
  return canContributeShowcase(row.status) ? row : null;
}

export async function assertShowcaseInvitationForUser(userId: string) {
  const row = await getShowcaseInvitationForUser(userId);
  if (!row) {
    throw new Error("仅受超级管理员邀请的用户可填写名人堂与经验文章。");
  }
  return row;
}
