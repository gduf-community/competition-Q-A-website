import type { HallOfFameStatus, HallOfFameRow } from "@/lib/contracts/profiles";
import type { AdminHallOfFameEntry } from "@/lib/contracts/hall-of-fame";
export type { HallOfFameStatus, HallOfFameRow } from "@/lib/contracts/profiles";
import { asc, eq } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { hallOfFameEntries, users } from "@/lib/db/schema";
import { normalizeUploadPublicUrl } from "@/lib/storage/public-url";

export interface CreateHallOfFameInput {
  userId: string;
  tag: string;
  bio?: string;
  adminBio?: string | null;
  status?: HallOfFameStatus;
  displayOrder?: number;
}

export interface UpdateHallOfFameInput {
  tag?: string;
  bio?: string;
  adminBio?: string | null;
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

export async function createHallOfFameEntry(
  input: CreateHallOfFameInput,
  createdBy?: string,
): Promise<HallOfFameAdminRow> {
  const db = assertDb();
  const [row] = await db
    .insert(hallOfFameEntries)
    .values({
      userId: input.userId,
      tag: input.tag,
      bio: input.bio ?? "",
      adminBio: input.adminBio ?? null,
      status: input.status ?? "invited",
      displayOrder: input.displayOrder ?? 0,
      createdBy: createdBy ?? null,
    })
    .returning();

  return enrichRow(row);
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
