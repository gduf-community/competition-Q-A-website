import type { AwardStatus, AwardShowcaseRow, PublicAwardDetail, AwardGalleryRow, AwardForReviewRow, MyAwardRow, AwardMemberRow, AwardMemberCandidate } from "@/lib/contracts/profiles";
export type { AwardStatus, AwardShowcaseRow, PublicAwardDetail, AwardGalleryRow, AwardForReviewRow, MyAwardRow, AwardMemberRow, AwardMemberCandidate } from "@/lib/contracts/profiles";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { isMissingRelationError } from "@/lib/db/errors";
import { awardCertificates, awardCertificateMembers, competitions, users } from "@/lib/db/schema";
import {
  hashEmailLookup,
  hashStudentNoLookup,
  maskEmail,
  maskStudentNo,
  resolveStoredEmail,
  resolveStoredStudentNo,
} from "@/lib/security/personal-data";
import { normalizeUploadPublicUrl } from "@/lib/storage/public-url";

interface AwardReviewFilters {
  status?: AwardStatus;
  allowedCompetitionIds?: string[];
}

function normalizeAwardImageUrl(value?: string | null) {
  if (!value) return "";
  return normalizeUploadPublicUrl(value) ?? value;
}

function assertDb() {
  if (isDemoDataEnabled()) {
    throw new Error("数据库未配置。");
  }
  return getDb();
}

/** 按奖状 ID 批量读取获奖成员名字；成员表未迁移时降级为空，不阻断公开展示。 */
async function listMemberNamesByAwardIds(
  awardIds: string[],
): Promise<Map<string, string[]>> {
  const namesByAward = new Map<string, string[]>();
  if (awardIds.length === 0) {
    return namesByAward;
  }

  const db = assertDb();
  try {
    const rows = await db
      .select({
        awardCertificateId: awardCertificateMembers.awardCertificateId,
        name: users.name,
      })
      .from(awardCertificateMembers)
      .innerJoin(users, eq(users.id, awardCertificateMembers.userId))
      .where(inArray(awardCertificateMembers.awardCertificateId, awardIds))
      .orderBy(asc(awardCertificateMembers.createdAt));

    for (const row of rows) {
      const list = namesByAward.get(row.awardCertificateId) ?? [];
      list.push(row.name);
      namesByAward.set(row.awardCertificateId, list);
    }
  } catch (error) {
    if (!isMissingRelationError(error)) {
      throw error;
    }
  }

  return namesByAward;
}

function toAwardForReviewRow(
  row: {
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
  },
  memberNames: string[] = [],
): AwardForReviewRow {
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
    memberNames,
  };
}

export async function listVisibleAwards(limit = 20): Promise<AwardShowcaseRow[]> {
  if (isDemoDataEnabled()) {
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

    const memberNamesByAward = await listMemberNamesByAwardIds(
      rows.map((row) => row.id),
    );

    return rows
      .map((row) => ({
        id: row.id,
        userId: row.userId,
        userName: row.userName ?? "匿名",
        memberNames: memberNamesByAward.get(row.id) ?? [],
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
  if (isDemoDataEnabled()) {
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

    const memberNamesByAward = await listMemberNamesByAwardIds([row.id]);

    return {
      id: row.id,
      userId: row.userId,
      userName: row.userName ?? "匿名",
      memberNames: memberNamesByAward.get(row.id) ?? [],
      competitionId: row.competitionId,
      competitionTitle: row.competitionTitle,
      awardLevel: row.awardLevel,
      imageUrl,
      imageLargeUrl: row.imageLargeUrl
        ? normalizeAwardImageUrl(row.imageLargeUrl)
        : null,
      createdAt: row.createdAt.toISOString(),
    };
  } catch {
    return null;
  }
}

export async function listApprovedAwardsForGallery(): Promise<
  AwardGalleryRow[]
> {
  if (isDemoDataEnabled()) {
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
        competitionYear: competitions.competitionYear,
        awardLevel: awardCertificates.awardLevel,
        imageThumbUrl: awardCertificates.imageThumbUrl,
        imageUrl: awardCertificates.imageUrl,
        imageLargeUrl: awardCertificates.imageLargeUrl,
        createdAt: awardCertificates.createdAt,
      })
      .from(awardCertificates)
      .innerJoin(users, eq(users.id, awardCertificates.userId))
      .innerJoin(
        competitions,
        sql`${competitions.id}::text = ${awardCertificates.competitionId}`,
      )
      .where(eq(awardCertificates.status, "approved"))
      .orderBy(
        desc(competitions.competitionYear),
        asc(awardCertificates.competitionTitle),
        asc(awardCertificates.displayOrder),
        desc(awardCertificates.createdAt),
      );

    const memberNamesByAward = await listMemberNamesByAwardIds(
      rows.map((row) => row.id),
    );

    return rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      userName: row.userName ?? "匿名",
      memberNames: memberNamesByAward.get(row.id) ?? [],
      competitionId: row.competitionId,
      competitionTitle: row.competitionTitle,
      competitionYear: row.competitionYear,
      awardLevel: row.awardLevel,
      imageUrl: normalizeAwardImageUrl(row.imageThumbUrl ?? row.imageUrl),
      imageLargeUrl: row.imageLargeUrl
        ? normalizeAwardImageUrl(row.imageLargeUrl)
        : null,
      createdAt: row.createdAt.toISOString(),
    }));
  } catch {
    return [];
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

  const memberNamesByAward = await listMemberNamesByAwardIds(
    rows.map((row) => row.id),
  );

  return rows.map((row) =>
    toAwardForReviewRow(row, memberNamesByAward.get(row.id) ?? []),
  );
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

  if (!rows[0]) {
    return null;
  }

  const memberNames =
    (await listMemberNamesByAwardIds([rows[0].id])).get(rows[0].id) ?? [];
  return toAwardForReviewRow(rows[0], memberNames);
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
  const ownedRows = await db.query.awardCertificates.findMany({
    where: eq(awardCertificates.userId, userId),
    orderBy: desc(awardCertificates.createdAt),
  });

  let memberLinks: Array<{ awardCertificateId: string }> = [];
  try {
    // 用 select API 而非 db.query：drizzle 的 query API 在 dev server 首次创建客户端时固化 schema，
    // 新增表后热重载不会重建该缓存，db.query.awardCertificateMembers 会一直为 undefined。
    memberLinks = await db
      .select({ awardCertificateId: awardCertificateMembers.awardCertificateId })
      .from(awardCertificateMembers)
      .where(eq(awardCertificateMembers.userId, userId));
  } catch (error) {
    if (!isMissingRelationError(error)) {
      throw error;
    }
  }

  const memberAwardIds = memberLinks.map((link) => link.awardCertificateId);
  let memberRows: typeof ownedRows = [];
  if (memberAwardIds.length > 0) {
    memberRows = await db.query.awardCertificates.findMany({
      where: and(
        inArray(awardCertificates.id, memberAwardIds),
        ne(awardCertificates.userId, userId),
      ),
      orderBy: desc(awardCertificates.createdAt),
    });
  }

  const combined = [
    ...ownedRows.map((row) => ({ row, role: "owner" as const })),
    ...memberRows.map((row) => ({ row, role: "member" as const })),
  ];

  const awardIds = combined.map((item) => item.row.id);
  const membersByAward = new Map<string, AwardMemberRow[]>();
  if (awardIds.length > 0) {
    try {
      const memberJoinRows = await db
        .select({
          awardCertificateId: awardCertificateMembers.awardCertificateId,
          userId: users.id,
          name: users.name,
          college: users.college,
        })
        .from(awardCertificateMembers)
        .innerJoin(users, eq(users.id, awardCertificateMembers.userId))
        .where(inArray(awardCertificateMembers.awardCertificateId, awardIds))
        .orderBy(asc(awardCertificateMembers.createdAt));

      for (const member of memberJoinRows) {
        const list = membersByAward.get(member.awardCertificateId) ?? [];
        list.push({
          userId: member.userId,
          name: member.name,
          college: member.college,
        });
        membersByAward.set(member.awardCertificateId, list);
      }
    } catch (error) {
      if (!isMissingRelationError(error)) {
        throw error;
      }
    }
  }

  return combined.map(({ row, role }) => ({
    id: row.id,
    userId: row.userId,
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
    role,
    members: membersByAward.get(row.id) ?? [],
  }));
}

export async function searchAwardMemberCandidates(
  query: string,
  excludeUserIds: string[] = [],
): Promise<AwardMemberCandidate[]> {
  const keyword = query.trim();
  if (!keyword) {
    return [];
  }

  const db = assertDb();
  const isEmail = keyword.includes("@");
  const hash = isEmail ? hashEmailLookup(keyword) : hashStudentNoLookup(keyword);

  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      college: users.college,
      status: users.status,
      email: users.email,
      emailCiphertext: users.emailCiphertext,
      studentNo: users.studentNo,
      studentNoCiphertext: users.studentNoCiphertext,
    })
    .from(users)
    .where(isEmail ? eq(users.emailHash, hash) : eq(users.studentNoHash, hash))
    .limit(10);

  return rows
    .filter((row) => row.status === "active")
    .filter((row) => !excludeUserIds.includes(row.id))
    .map((row) => {
      const email = resolveStoredEmail(row);
      const studentNo = resolveStoredStudentNo(row);
      return {
        id: row.id,
        name: row.name,
        college: row.college,
        emailMasked: email ? maskEmail(email) : null,
        studentNoMasked: studentNo ? maskStudentNo(studentNo) : null,
      };
    });
}

export async function listAwardMembers(awardId: string): Promise<AwardMemberRow[]> {
  const db = assertDb();
  const rows = await db
    .select({
      userId: users.id,
      name: users.name,
      college: users.college,
    })
    .from(awardCertificateMembers)
    .innerJoin(users, eq(users.id, awardCertificateMembers.userId))
    .where(eq(awardCertificateMembers.awardCertificateId, awardId))
    .orderBy(asc(awardCertificateMembers.createdAt));

  return rows.map((row) => ({
    userId: row.userId,
    name: row.name,
    college: row.college,
  }));
}

export async function addAwardMembers(
  awardId: string,
  memberIds: string[],
  ownerId: string,
): Promise<AwardMemberRow[]> {
  const db = assertDb();
  const existing = await db.query.awardCertificates.findFirst({
    where: eq(awardCertificates.id, awardId),
  });

  if (!existing) {
    throw new Error("奖状记录不存在。");
  }
  if (existing.userId !== ownerId) {
    throw new Error("无权操作该奖状记录。");
  }

  // 上传者始终是奖状获奖成员之一：candidates 恒定包含 ownerId，
  // 上传与后续添加成员时都会自动补上（或自愈缺失的）owner 成员行。
  const candidates = [...new Set([ownerId, ...memberIds])].filter((id) => id);
  if (candidates.length === 0) {
    return listAwardMembers(awardId);
  }

  const foundUsers = await db
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.id, candidates));
  const validIds = foundUsers.map((row) => row.id);

  if (validIds.length > 0) {
    await db
      .insert(awardCertificateMembers)
      .values(
        validIds.map((userId) => ({
          awardCertificateId: awardId,
          userId,
          addedBy: ownerId,
        })),
      )
      .onConflictDoNothing();
  }

  return listAwardMembers(awardId);
}

export async function removeAwardMember(
  awardId: string,
  memberId: string,
  ownerId: string,
): Promise<AwardMemberRow[]> {
  const db = assertDb();
  const existing = await db.query.awardCertificates.findFirst({
    where: eq(awardCertificates.id, awardId),
  });

  if (!existing) {
    throw new Error("奖状记录不存在。");
  }
  if (existing.userId !== ownerId) {
    throw new Error("无权操作该奖状记录。");
  }
  if (memberId === ownerId) {
    throw new Error("上传者作为奖状成员不可移除。");
  }

  await db
    .delete(awardCertificateMembers)
    .where(
      and(
        eq(awardCertificateMembers.awardCertificateId, awardId),
        eq(awardCertificateMembers.userId, memberId),
      ),
    );

  return listAwardMembers(awardId);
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
