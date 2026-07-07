import { asc, eq } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { hallOfFameEntries, users } from "@/lib/db/schema";
import { normalizeUploadPublicUrl } from "@/lib/storage/public-url";
import { mockHallOfFame } from "@/lib/mock-data";

export type HallOfFameStatus = "invited" | "candidate" | "active" | "hidden";

export interface HallOfFameRow {
  id: string;
  userId: string;
  userName: string;
  userImage: string | null;
  college: string | null;
  tag: string;
  bio: string;
  adminBio: string | null;
  status: HallOfFameStatus;
  displayOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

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

function assertDb() {
  if (!isDatabaseConfigured()) {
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
): Promise<HallOfFameRow> {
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
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listAllAdmin(): Promise<HallOfFameRow[]> {
  const db = assertDb();
  const rows = await db.query.hallOfFameEntries.findMany({
    orderBy: asc(hallOfFameEntries.displayOrder),
  });
  return Promise.all(rows.map(enrichRow));
}

export async function getOneAdmin(id: string): Promise<HallOfFameRow | null> {
  const db = assertDb();
  const row = await db.query.hallOfFameEntries.findFirst({
    where: eq(hallOfFameEntries.id, id),
  });
  return row ? enrichRow(row) : null;
}

export async function createHallOfFameEntry(
  input: CreateHallOfFameInput,
  createdBy?: string,
): Promise<HallOfFameRow> {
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
): Promise<HallOfFameRow> {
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
  if (!isDatabaseConfigured()) {
    // 返回 mock 数据
    return mockHallOfFame.map((entry) => ({
      id: entry.id,
      userId: entry.userId,
      userName: entry.userName,
      userImage: entry.userImage,
      college: entry.college,
      tag: entry.tag,
      bio: entry.bio,
      adminBio: null,
      status: "active" as const,
      displayOrder: entry.displayOrder,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
  }

  const db = assertDb();
  const rows = await db.query.hallOfFameEntries.findMany({
    where: eq(hallOfFameEntries.status, "active"),
    orderBy: asc(hallOfFameEntries.displayOrder),
  });
  return Promise.all(rows.map(enrichRow));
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
