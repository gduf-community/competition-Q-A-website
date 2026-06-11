import { and, asc, desc, eq, inArray } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { awardCertificates, users } from "@/lib/db/schema";
import { normalizeUploadPublicUrl } from "@/lib/storage/public-url";

export type AwardStatus = "pending" | "approved" | "rejected";

export interface AwardShowcaseRow {
  id: string;
  userId: string;
  userName: string;
  competitionId: string;
  competitionTitle: string;
  awardLevel: string | null;
  imageUrl: string;
}

export interface AwardForReviewRow {
  id: string;
  userId: string;
  userName: string;
  userImage: string | null;
  competitionId: string;
  competitionTitle: string;
  awardLevel: string | null;
  imageUrl: string;
  status: string;
  reviewComment: string | null;
  createdAt: string;
}

interface AwardReviewFilters {
  status?: AwardStatus;
  allowedCompetitionIds?: string[];
}

export interface MyAwardRow {
  id: string;
  competitionId: string;
  competitionTitle: string;
  awardLevel: string | null;
  imageUrl: string;
  status: string;
  reviewComment: string | null;
  createdAt: string;
}

function normalizeAwardImageUrl(value: string) {
  return normalizeUploadPublicUrl(value) ?? value;
}

function assertDb() {
  if (!isDatabaseConfigured()) {
    throw new Error("数据库未配置。");
  }
  return getDb();
}

function toAwardForReviewRow(row: {
  id: string;
  userId: string;
  userName: string | null;
  userImage: string | null;
  competitionId: string;
  competitionTitle: string;
  awardLevel: string | null;
  imageUrl: string;
  status: string;
  reviewComment: string | null;
  createdAt: Date;
}): AwardForReviewRow {
  return {
    id: row.id,
    userId: row.userId,
    userName: row.userName ?? "匿名",
    userImage: row.userImage,
    competitionId: row.competitionId,
    competitionTitle: row.competitionTitle,
    awardLevel: row.awardLevel,
    imageUrl: normalizeAwardImageUrl(row.imageUrl),
    status: row.status,
    reviewComment: row.reviewComment,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listVisibleAwards(
  limit = 12,
): Promise<AwardShowcaseRow[]> {
  if (!isDatabaseConfigured()) {
    return [];
  }

  try {
    const db = getDb();
    const rows = await db
      .select({
        id: awardCertificates.id,
        userId: awardCertificates.userId,
        userName: users.name,
        competitionId: awardCertificates.competitionId,
        competitionTitle: awardCertificates.competitionTitle,
        awardLevel: awardCertificates.awardLevel,
        imageUrl: awardCertificates.imageUrl,
      })
      .from(awardCertificates)
      .innerJoin(users, eq(users.id, awardCertificates.userId))
      .where(eq(awardCertificates.status, "approved"))
      .orderBy(asc(awardCertificates.displayOrder))
      .limit(limit);

    return rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      userName: row.userName ?? "匿名",
      competitionId: row.competitionId,
      competitionTitle: row.competitionTitle,
      awardLevel: row.awardLevel,
      imageUrl: normalizeAwardImageUrl(row.imageUrl),
    }));
  } catch {
    return [];
  }
}

export async function listAwardsForReview(
  filters: AwardReviewFilters = {},
): Promise<AwardForReviewRow[]> {
  if (filters.allowedCompetitionIds && filters.allowedCompetitionIds.length === 0) {
    return [];
  }

  const db = assertDb();
  const conditions = [];

  if (filters.status) {
    conditions.push(eq(awardCertificates.status, filters.status));
  }

  if (filters.allowedCompetitionIds && filters.allowedCompetitionIds.length > 0) {
    conditions.push(
      inArray(awardCertificates.competitionId, filters.allowedCompetitionIds),
    );
  }

  const rows = await db
    .select({
      id: awardCertificates.id,
      userId: awardCertificates.userId,
      userName: users.name,
      userImage: users.image,
      competitionId: awardCertificates.competitionId,
      competitionTitle: awardCertificates.competitionTitle,
      awardLevel: awardCertificates.awardLevel,
      imageUrl: awardCertificates.imageUrl,
      status: awardCertificates.status,
      reviewComment: awardCertificates.reviewComment,
      createdAt: awardCertificates.createdAt,
    })
    .from(awardCertificates)
    .innerJoin(users, eq(users.id, awardCertificates.userId))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(awardCertificates.createdAt));

  return rows.map(toAwardForReviewRow);
}

export async function getAwardForReviewById(
  id: string,
): Promise<AwardForReviewRow | null> {
  const db = assertDb();
  const rows = await db
    .select({
      id: awardCertificates.id,
      userId: awardCertificates.userId,
      userName: users.name,
      userImage: users.image,
      competitionId: awardCertificates.competitionId,
      competitionTitle: awardCertificates.competitionTitle,
      awardLevel: awardCertificates.awardLevel,
      imageUrl: awardCertificates.imageUrl,
      status: awardCertificates.status,
      reviewComment: awardCertificates.reviewComment,
      createdAt: awardCertificates.createdAt,
    })
    .from(awardCertificates)
    .innerJoin(users, eq(users.id, awardCertificates.userId))
    .where(eq(awardCertificates.id, id))
    .limit(1);

  return rows[0] ? toAwardForReviewRow(rows[0]) : null;
}

export async function reviewAward(
  id: string,
  action: "approve" | "reject",
  reviewerId: string,
  comment?: string,
): Promise<void> {
  const db = assertDb();
  const [row] = await db
    .update(awardCertificates)
    .set({
      status: action === "approve" ? "approved" : "rejected",
      reviewerId,
      reviewComment: comment ?? null,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(awardCertificates.id, id))
    .returning({ id: awardCertificates.id });

  if (!row) {
    throw new Error("Award certificate not found.");
  }
}

export async function listMyAwards(userId: string): Promise<MyAwardRow[]> {
  const db = assertDb();
  const rows = await db.query.awardCertificates.findMany({
    where: eq(awardCertificates.userId, userId),
    orderBy: desc(awardCertificates.createdAt),
  });

  return rows.map((row) => ({
    id: row.id,
    competitionId: row.competitionId,
    competitionTitle: row.competitionTitle,
    awardLevel: row.awardLevel,
    imageUrl: normalizeAwardImageUrl(row.imageUrl),
    status: row.status,
    reviewComment: row.reviewComment,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function deleteMyAward(userId: string, id: string): Promise<void> {
  const db = assertDb();
  const existing = await db.query.awardCertificates.findFirst({
    where: eq(awardCertificates.id, id),
  });

  if (!existing) {
    throw new Error("奖状记录不存在。");
  }

  if (existing.userId !== userId) {
    throw new Error("无权操作该奖状记录。");
  }

  await db.delete(awardCertificates).where(eq(awardCertificates.id, id));
}
