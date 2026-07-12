import { and, asc, desc, eq, inArray } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { awardCertificates, users } from "@/lib/db/schema";
import { normalizeUploadPublicUrl } from "@/lib/storage/public-url";
import { mockAwards } from "@/lib/mock-data";

export type AwardStatus = "pending" | "approved" | "rejected";

export interface TeamMember {
  name?: string;
  role?: string;
  college?: string;
  [key: string]: unknown;
}

export interface AwardShowcaseRow {
  id: string;
  userId: string;
  userName: string;
  competitionId: string;
  competitionTitle: string;
  awardLevel: string | null;
  imageUrl: string;
}

export interface PublicAwardDetail {
  id: string;
  userId: string;
  userName: string;
  competitionId: string;
  competitionTitle: string;
  awardLevel: string | null;
  imageUrl: string;
  imageLargeUrl: string | null;
  teamName: string | null;
  teamMembersJson: TeamMember[];
  createdAt: string;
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
  imageLargeUrl: string | null;
  status: string;
  showOnHomepage: boolean;
  reviewComment: string | null;
  displayOrder: number;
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
  imageLargeUrl: string | null;
  status: string;
  showOnHomepage: boolean;
  reviewComment: string | null;
  displayOrder: number;
  createdAt: string;
}

function normalizeAwardImageUrl(value?: string | null) {
  if (!value) return "";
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
  imageLargeUrl: string | null;
  status: string;
  showOnHomepage: boolean;
  reviewComment: string | null;
  displayOrder: number;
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
    imageLargeUrl: row.imageLargeUrl
      ? normalizeAwardImageUrl(row.imageLargeUrl)
      : null,
    status: row.status,
    showOnHomepage: row.showOnHomepage,
    reviewComment: row.reviewComment,
    displayOrder: row.displayOrder,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listVisibleAwards(limit = 8): Promise<AwardShowcaseRow[]> {
  if (!isDatabaseConfigured()) {
    // 返回 mock 数据
    return mockAwards.slice(0, limit).map((award) => ({
      id: award.id,
      userId: award.userId,
      userName: award.userName,
      competitionId: award.competitionId,
      competitionTitle: award.competitionTitle,
      awardLevel: award.awardLevel,
      imageUrl: award.imageUrl,
    }));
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
        imageThumbUrl: awardCertificates.imageThumbUrl,
        imageUrl: awardCertificates.imageUrl,
      })
      .from(awardCertificates)
      .innerJoin(users, eq(users.id, awardCertificates.userId))
      .where(
        and(
          eq(awardCertificates.status, "approved"),
          eq(awardCertificates.showOnHomepage, true),
        ),
      )
      .orderBy(
        asc(awardCertificates.displayOrder),
        desc(awardCertificates.createdAt),
      )
      .limit(limit);

    return rows
      .map((row) => ({
        id: row.id,
        userId: row.userId,
        userName: row.userName ?? "匿名",
        competitionId: row.competitionId,
        competitionTitle: row.competitionTitle,
        awardLevel: row.awardLevel,
        imageUrl: normalizeAwardImageUrl(row.imageThumbUrl ?? row.imageUrl),
      }))
      .filter((row) => row.imageUrl);
  } catch {
    return [];
  }
}

export async function getVisibleAwardById(
  id: string,
): Promise<PublicAwardDetail | null> {
  if (!isDatabaseConfigured()) {
    // 从 mock 数据中查找
    const award = mockAwards.find((a) => a.id === id);
    if (award) {
      return {
        id: award.id,
        userId: award.userId,
        userName: award.userName,
        competitionId: award.competitionId,
        competitionTitle: award.competitionTitle,
        awardLevel: award.awardLevel,
        imageUrl: award.imageUrl,
        imageLargeUrl: award.imageLargeUrl,
        teamName: award.teamName,
        teamMembersJson: award.teamMembersJson as unknown as TeamMember[],
        createdAt: award.createdAt,
      };
    }
    // 如果找不到，返回第一个
    if (mockAwards.length > 0) {
      const first = mockAwards[0];
      return {
        id: first.id,
        userId: first.userId,
        userName: first.userName,
        competitionId: first.competitionId,
        competitionTitle: first.competitionTitle,
        awardLevel: first.awardLevel,
        imageUrl: first.imageUrl,
        imageLargeUrl: first.imageLargeUrl,
        teamName: first.teamName,
        teamMembersJson: first.teamMembersJson as unknown as TeamMember[],
        createdAt: first.createdAt,
      };
    }
    return null;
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
        imageThumbUrl: awardCertificates.imageThumbUrl,
        imageUrl: awardCertificates.imageUrl,
        imageLargeUrl: awardCertificates.imageLargeUrl,
        teamName: awardCertificates.teamName,
        teamMembersJson: awardCertificates.teamMembersJson,
        createdAt: awardCertificates.createdAt,
      })
      .from(awardCertificates)
      .innerJoin(users, eq(users.id, awardCertificates.userId))
      .where(
        and(
          eq(awardCertificates.id, id),
          eq(awardCertificates.status, "approved"),
          eq(awardCertificates.showOnHomepage, true),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!row) {
      return null;
    }

    const imageUrl = normalizeAwardImageUrl(
      row.imageLargeUrl ?? row.imageUrl ?? row.imageThumbUrl,
    );

    if (!imageUrl) {
      return null;
    }

    return {
      id: row.id,
      userId: row.userId,
      userName: row.userName ?? "匿名",
      competitionId: row.competitionId,
      competitionTitle: row.competitionTitle,
      awardLevel: row.awardLevel,
      imageUrl,
      imageLargeUrl: row.imageLargeUrl
        ? normalizeAwardImageUrl(row.imageLargeUrl)
        : null,
      teamName: row.teamName,
      teamMembersJson: (row.teamMembersJson as unknown as TeamMember[]) || [],
      createdAt: row.createdAt.toISOString(),
    };
  } catch {
    return null;
  }
}

export async function listAwardsForReview(
  filters: AwardReviewFilters = {},
): Promise<AwardForReviewRow[]> {
  if (
    filters.allowedCompetitionIds &&
    filters.allowedCompetitionIds.length === 0
  ) {
    return [];
  }

  const db = assertDb();
  const conditions = [];

  if (filters.status) {
    conditions.push(eq(awardCertificates.status, filters.status));
  }

  if (
    filters.allowedCompetitionIds &&
    filters.allowedCompetitionIds.length > 0
  ) {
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
      imageLargeUrl: awardCertificates.imageLargeUrl,
      status: awardCertificates.status,
      showOnHomepage: awardCertificates.showOnHomepage,
      reviewComment: awardCertificates.reviewComment,
      displayOrder: awardCertificates.displayOrder,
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
      imageLargeUrl: awardCertificates.imageLargeUrl,
      status: awardCertificates.status,
      showOnHomepage: awardCertificates.showOnHomepage,
      reviewComment: awardCertificates.reviewComment,
      displayOrder: awardCertificates.displayOrder,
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
  const updates: Partial<typeof awardCertificates.$inferInsert> = {
    status: action === "approve" ? "approved" : "rejected",
    reviewerId,
    reviewComment: comment ?? null,
    reviewedAt: new Date(),
    updatedAt: new Date(),
  };

  if (action === "reject") {
    updates.showOnHomepage = false;
  }

  const [row] = await db
    .update(awardCertificates)
    .set(updates)
    .where(
      and(
        eq(awardCertificates.id, id),
        eq(awardCertificates.status, "pending"),
      ),
    )
    .returning({ id: awardCertificates.id });

  if (!row) {
    throw new Error("Award certificate is not pending.");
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
    imageLargeUrl: row.imageLargeUrl
      ? normalizeAwardImageUrl(row.imageLargeUrl)
      : null,
    status: row.status,
    showOnHomepage: row.showOnHomepage,
    reviewComment: row.reviewComment,
    displayOrder: row.displayOrder,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function updateAwardHomepageShowcase(
  id: string,
  input: { showOnHomepage: boolean; displayOrder: number },
): Promise<void> {
  const db = assertDb();
  const [existing] = await db
    .select({
      id: awardCertificates.id,
      status: awardCertificates.status,
    })
    .from(awardCertificates)
    .where(eq(awardCertificates.id, id))
    .limit(1);

  if (!existing) {
    throw new Error("Award certificate not found.");
  }

  if (existing.status !== "approved" && input.showOnHomepage) {
    throw new Error("Only approved awards can be shown on homepage.");
  }

  await db
    .update(awardCertificates)
    .set({
      showOnHomepage: input.showOnHomepage,
      displayOrder: input.displayOrder,
      updatedAt: new Date(),
    })
    .where(eq(awardCertificates.id, id));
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

export async function deleteAwardById(id: string): Promise<void> {
  const db = assertDb();
  const existing = await db.query.awardCertificates.findFirst({
    where: eq(awardCertificates.id, id),
  });

  if (!existing) {
    throw new Error("Award certificate not found.");
  }

  await db.delete(awardCertificates).where(eq(awardCertificates.id, id));
}
