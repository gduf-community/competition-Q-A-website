import { asc, desc, eq } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { awardCertificates, users } from "@/lib/db/schema";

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

    return rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      userName: r.userName ?? "匿名",
      competitionId: r.competitionId,
      competitionTitle: r.competitionTitle,
      awardLevel: r.awardLevel,
      imageUrl: r.imageUrl,
    }));
  } catch {
    return [];
  }
}

function assertDb() {
  if (!isDatabaseConfigured()) {
    throw new Error("数据库未配置。");
  }
  return getDb();
}

export async function listAwardsForReview(
  statusFilter?: AwardStatus,
): Promise<AwardForReviewRow[]> {
  const db = assertDb();
  const where = statusFilter
    ? eq(awardCertificates.status, statusFilter)
    : undefined;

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
    .where(where)
    .orderBy(desc(awardCertificates.createdAt));

  return rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    userName: r.userName ?? "匿名",
    userImage: r.userImage,
    competitionId: r.competitionId,
    competitionTitle: r.competitionTitle,
    awardLevel: r.awardLevel,
    imageUrl: r.imageUrl,
    status: r.status,
    reviewComment: r.reviewComment,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function reviewAward(
  id: string,
  action: "approve" | "reject",
  reviewerId: string,
  comment?: string,
): Promise<void> {
  const db = assertDb();
  await db
    .update(awardCertificates)
    .set({
      status: action === "approve" ? "approved" : "rejected",
      reviewerId,
      reviewComment: comment ?? null,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(awardCertificates.id, id));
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

export async function listMyAwards(userId: string): Promise<MyAwardRow[]> {
  const db = assertDb();
  const rows = await db.query.awardCertificates.findMany({
    where: eq(awardCertificates.userId, userId),
    orderBy: desc(awardCertificates.createdAt),
  });

  return rows.map((r) => ({
    id: r.id,
    competitionId: r.competitionId,
    competitionTitle: r.competitionTitle,
    awardLevel: r.awardLevel,
    imageUrl: r.imageUrl,
    status: r.status,
    reviewComment: r.reviewComment,
    createdAt: r.createdAt.toISOString(),
  }));
}
