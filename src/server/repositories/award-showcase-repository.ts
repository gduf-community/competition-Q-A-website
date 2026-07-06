import { and, asc, desc, eq, inArray } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import {
  awardCertificates,
  registrationTeamMembers,
  registrations,
  users,
} from "@/lib/db/schema";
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

export interface PublicAwardDetail {
  id: string;
  userId: string;
  userName: string;
  competitionId: string;
  competitionTitle: string;
  awardLevel: string | null;
  imageUrl: string;
  imageLargeUrl: string | null;
  createdAt: string;
  teamName: string | null;
  teamMembers: PublicAwardTeamMember[];
}

export interface PublicAwardTeamMember {
  name: string;
  college: string | null;
  major: string | null;
  grade: string | null;
  isLeader: boolean;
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

    const registrationRows = await db
      .select({
        id: registrations.id,
        applyMode: registrations.applyMode,
        payloadJson: registrations.payloadJson,
      })
      .from(registrations)
      .where(
        and(
          eq(registrations.competitionId, row.competitionId),
          eq(registrations.applicantUserId, row.userId),
          inArray(registrations.status, ["submitted", "approved"]),
        ),
      )
      .orderBy(desc(registrations.submittedAt), desc(registrations.updatedAt))
      .limit(1);

    const registration = registrationRows[0];
    const isTeamMode = registration?.applyMode === "team";
    const teamNameFromPayload = registration?.payloadJson?.teamName;
    const teamName =
      isTeamMode && typeof teamNameFromPayload === "string"
        ? teamNameFromPayload.trim() || null
        : null;

    let teamMembers: PublicAwardTeamMember[] = [];
    if (registration && isTeamMode) {
      const memberRows = await db
        .select({
          name: registrationTeamMembers.name,
          college: registrationTeamMembers.college,
          major: registrationTeamMembers.major,
          grade: registrationTeamMembers.grade,
          isLeader: registrationTeamMembers.isLeader,
          sortOrder: registrationTeamMembers.sortOrder,
          createdAt: registrationTeamMembers.createdAt,
        })
        .from(registrationTeamMembers)
        .where(eq(registrationTeamMembers.registrationId, registration.id))
        .orderBy(
          asc(registrationTeamMembers.sortOrder),
          asc(registrationTeamMembers.createdAt),
        );

      teamMembers = memberRows.map((member, index) => ({
        name: member.name,
        college: member.college,
        major: member.major,
        grade: member.grade,
        isLeader: member.isLeader || index === 0,
      }));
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
      createdAt: row.createdAt.toISOString(),
      teamName,
      teamMembers,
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
