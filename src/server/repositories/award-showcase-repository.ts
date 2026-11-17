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

/**
 * 按奖状 ID 批量读取获奖成员名字；成员表未迁移时降级为空，不阻断公开展示。
 * - onlyVerified：公开展示只回传核验通过的成员（奖状 approved + 成员 verified）；
 * - 管理员审核视图不传该选项，可见 pending 与 verified 的全部在册成员。
 * - removed（软删除）行在两种视角下都不展示。
 */
export async function listMemberNamesByAwardIds(
  awardIds: string[],
  options: { onlyVerified?: boolean } = {},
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
      .where(
        and(
          inArray(awardCertificateMembers.awardCertificateId, awardIds),
          ne(awardCertificateMembers.status, "removed"),
          ...(options.onlyVerified
            ? [eq(awardCertificateMembers.status, "verified")]
            : []),
        ),
      )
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
    awardScope: string | null;
    awardLevel: string | null;
    awardLevelText: string | null;
    awardYear: number | null;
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
    awardScope: row.awardScope,
    awardLevel: row.awardLevel,
    awardLevelText: row.awardLevelText,
    awardYear: row.awardYear,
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
        awardScope: awardCertificates.awardScope,
        awardLevel: awardCertificates.awardLevel,
        awardLevelText: awardCertificates.awardLevelText,
        awardYear: awardCertificates.awardYear,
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
      { onlyVerified: true },
    );

    return rows
      .map((row) => ({
        id: row.id,
        userId: row.userId,
        userName: row.userName ?? "匿名",
        memberNames: memberNamesByAward.get(row.id) ?? [],
        competitionId: row.competitionId,
        competitionTitle: row.competitionTitle,
        awardScope: row.awardScope,
        awardLevel: row.awardLevel,
        awardLevelText: row.awardLevelText,
        awardYear: row.awardYear,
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
        awardScope: awardCertificates.awardScope,
        awardLevel: awardCertificates.awardLevel,
        awardLevelText: awardCertificates.awardLevelText,
        awardYear: awardCertificates.awardYear,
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

    const memberNamesByAward = await listMemberNamesByAwardIds([row.id], {
      onlyVerified: true,
    });

    return {
      id: row.id,
      userId: row.userId,
      userName: row.userName ?? "匿名",
      memberNames: memberNamesByAward.get(row.id) ?? [],
      competitionId: row.competitionId,
      competitionTitle: row.competitionTitle,
      awardScope: row.awardScope,
      awardLevel: row.awardLevel,
      awardLevelText: row.awardLevelText,
      awardYear: row.awardYear,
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

  const db = getDb();
  const rows = await db
    .select({
      id: awardCertificates.id,
      userId: awardCertificates.userId,
      userName: users.name,
      competitionId: awardCertificates.competitionId,
      competitionTitle: awardCertificates.competitionTitle,
      competitionYear: competitions.competitionYear,
      awardScope: awardCertificates.awardScope,
      awardLevel: awardCertificates.awardLevel,
      awardLevelText: awardCertificates.awardLevelText,
      awardYear: awardCertificates.awardYear,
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
    { onlyVerified: true },
  );

  return rows.map((row) => ({
    id: row.id,
    userId: row.userId,
    userName: row.userName ?? "匿名",
    memberNames: memberNamesByAward.get(row.id) ?? [],
    competitionId: row.competitionId,
    competitionTitle: row.competitionTitle,
    competitionYear: row.competitionYear,
    awardScope: row.awardScope,
    awardLevel: row.awardLevel,
    awardLevelText: row.awardLevelText,
    awardYear: row.awardYear,
    imageUrl: normalizeAwardImageUrl(row.imageThumbUrl ?? row.imageUrl),
    imageLargeUrl: row.imageLargeUrl
      ? normalizeAwardImageUrl(row.imageLargeUrl)
      : null,
    createdAt: row.createdAt.toISOString(),
  }));
}

/** Run after member and asset reads; a revoked certificate must not retain public metadata. */
export async function filterCurrentlyApprovedAwards(rows: AwardGalleryRow[]): Promise<AwardGalleryRow[]> {
  if (!rows.length || isDemoDataEnabled()) return [];
  const current = await getDb().execute<{ id: string }>(sql`SELECT id::text FROM award_certificate
    WHERE id = ANY(${sql.param(rows.map(row => row.id))}::uuid[]) AND status='approved'`);
  const approved = new Set(current.rows.map(row => row.id));
  return rows.filter(row => approved.has(row.id));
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
      awardScope: awardCertificates.awardScope,
      awardLevel: awardCertificates.awardLevel,
      awardLevelText: awardCertificates.awardLevelText,
      awardYear: awardCertificates.awardYear,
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
      awardScope: awardCertificates.awardScope,
      awardLevel: awardCertificates.awardLevel,
      awardLevelText: awardCertificates.awardLevelText,
      awardYear: awardCertificates.awardYear,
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
  await db.transaction(async (tx) => {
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

    const [row] = await tx
      .update(awardCertificates)
      .set(updates)
      .where(
        and(
          eq(awardCertificates.id, id),
          eq(awardCertificates.status, "pending"),
        ),
      )
      .returning({ id: awardCertificates.id });

    // 文案被 review 路由精确匹配（409），不可改动。
    if (!row) {
      throw new Error("Award certificate is not pending.");
    }

    // 批准时整份成员名单随奖状审核整体核验（pending → verified），
    // 记录核验人与时间；驳回时成员保持 pending。
    if (action === "approve") {
      await tx
        .update(awardCertificateMembers)
        .set({
          status: "verified",
          verifiedBy: reviewerId,
          verifiedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(awardCertificateMembers.awardCertificateId, id),
            eq(awardCertificateMembers.status, "pending"),
          ),
        );
    }
  });
}

export async function listMyAwards(userId: string): Promise<MyAwardRow[]> {
  const db = assertDb();
  // 用 select API 而非 db.query：drizzle 的 query API 在 dev server 首次创建客户端时固化 schema，
  // 新增列后热重载不会重建该缓存，db.query.awardCertificates 会一直缺失 award_scope 列。
  const awardColumns = {
    id: awardCertificates.id,
    userId: awardCertificates.userId,
    competitionId: awardCertificates.competitionId,
    competitionTitle: awardCertificates.competitionTitle,
    awardScope: awardCertificates.awardScope,
    awardLevel: awardCertificates.awardLevel,
    awardLevelText: awardCertificates.awardLevelText,
    awardYear: awardCertificates.awardYear,
    imageUrl: awardCertificates.imageUrl,
    imageLargeUrl: awardCertificates.imageLargeUrl,
    status: awardCertificates.status,
    showOnHomepage: awardCertificates.showOnHomepage,
    reviewComment: awardCertificates.reviewComment,
    displayOrder: awardCertificates.displayOrder,
    createdAt: awardCertificates.createdAt,
  };

  const ownedRows = await db
    .select(awardColumns)
    .from(awardCertificates)
    .where(eq(awardCertificates.userId, userId))
    .orderBy(desc(awardCertificates.createdAt));

  let memberLinks: Array<{ awardCertificateId: string }> = [];
  try {
    // 仅核验通过的成员关联才计入「我的成果」：被加入名单但未随奖状审核核验的成员端完全无感知。
    memberLinks = await db
      .select({ awardCertificateId: awardCertificateMembers.awardCertificateId })
      .from(awardCertificateMembers)
      .where(
        and(
          eq(awardCertificateMembers.userId, userId),
          eq(awardCertificateMembers.status, "verified"),
        ),
      );
  } catch (error) {
    if (!isMissingRelationError(error)) {
      throw error;
    }
  }

  const memberAwardIds = memberLinks.map((link) => link.awardCertificateId);
  let memberRows: typeof ownedRows = [];
  if (memberAwardIds.length > 0) {
    memberRows = await db
      .select(awardColumns)
      .from(awardCertificates)
      .where(
        and(
          inArray(awardCertificates.id, memberAwardIds),
          ne(awardCertificates.userId, userId),
          eq(awardCertificates.status, "approved"),
        ),
      )
      .orderBy(desc(awardCertificates.createdAt));
  }

  const combined = [
    ...ownedRows.map((row) => ({ row, role: "owner" as const })),
    ...memberRows.map((row) => ({ row, role: "member" as const })),
  ];

  const awardIds = combined.map((item) => item.row.id);
  const membersByAward = new Map<string, AwardMemberRow[]>();
  if (awardIds.length > 0) {
    try {
      // 详情名单供 owner 管理弹窗展示在册成员（含 pending），仅排除已软删除的成员。
      const memberJoinRows = await db
        .select({
          awardCertificateId: awardCertificateMembers.awardCertificateId,
          userId: users.id,
          name: users.name,
          college: users.college,
        })
        .from(awardCertificateMembers)
        .innerJoin(users, eq(users.id, awardCertificateMembers.userId))
        .where(
          and(
            inArray(awardCertificateMembers.awardCertificateId, awardIds),
            ne(awardCertificateMembers.status, "removed"),
          ),
        )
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
    awardScope: row.awardScope,
    awardLevel: row.awardLevel,
    awardLevelText: row.awardLevelText,
    awardYear: row.awardYear,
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
    .where(
      and(
        eq(awardCertificateMembers.awardCertificateId, awardId),
        ne(awardCertificateMembers.status, "removed"),
      ),
    )
    .orderBy(asc(awardCertificateMembers.createdAt));

  return rows.map((row) => ({
    userId: row.userId,
    name: row.name,
    college: row.college,
  }));
}

/**
 * 对象级授权读取成员名单：仅上传者、已核验的获奖成员或管理员可读。
 * 未授权与奖状不存在统一返回 null，由路由映射为 404（不泄漏存在性）。
 */
export async function listAwardMembersForUser(
  awardId: string,
  viewerId: string,
  isAdmin: boolean,
): Promise<AwardMemberRow[] | null> {
  const db = assertDb();
  const [award] = await db
    .select({ id: awardCertificates.id, userId: awardCertificates.userId })
    .from(awardCertificates)
    .where(eq(awardCertificates.id, awardId))
    .limit(1);

  if (!award) {
    return null;
  }
  if (award.userId === viewerId || isAdmin) {
    return listAwardMembers(awardId);
  }

  const memberRows = await db
    .select({ userId: awardCertificateMembers.userId })
    .from(awardCertificateMembers)
    .where(
      and(
        eq(awardCertificateMembers.awardCertificateId, awardId),
        eq(awardCertificateMembers.userId, viewerId),
        eq(awardCertificateMembers.status, "verified"),
      ),
    )
    .limit(1);

  if (memberRows.length === 0) {
    return null;
  }
  return listAwardMembers(awardId);
}

/**
 * 事务性创建奖状 + 成员名单：成员校验失败（不存在/停用）时整体回滚，
 * 不会留下缺少成员行的孤儿奖状，重试也不会产生重复记录。
 * memberIds 由调用方完成 UUID 校验、去重与 20 人上限。
 */
export async function createAwardWithMembers(input: {
  userId: string;
  competitionId: string;
  competitionTitle: string;
  awardScope: string;
  awardLevel: string;
  awardLevelText?: string | null;
  awardYear: number;
  imageUrl: string;
  imageThumbUrl: string;
  imageLargeUrl: string;
  memberIds: string[];
}): Promise<{ id: string }> {
  const db = assertDb();
  return await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(awardCertificates)
      .values({
        userId: input.userId,
        competitionId: input.competitionId,
        competitionTitle: input.competitionTitle,
        awardScope: input.awardScope,
        awardLevel: input.awardLevel,
        awardLevelText: input.awardLevelText ?? null,
        awardYear: input.awardYear,
        imageUrl: input.imageUrl,
        imageThumbUrl: input.imageThumbUrl,
        imageLargeUrl: input.imageLargeUrl,
      })
      .returning({ id: awardCertificates.id });

    const candidates = [...new Set(input.memberIds)].filter((id) => id);
    if (candidates.length > 0) {
      const foundUsers = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(inArray(users.id, candidates), eq(users.status, "active")));
      if (foundUsers.length !== candidates.length) {
        throw new Error("部分成员账号不存在或已停用。");
      }
    }

    // 上传者始终是获奖成员之一（source=upload）；协作成员 source=owner_added。
    // 全部 pending，待管理员批准奖状时整体核验（见 reviewAward）。
    await tx.insert(awardCertificateMembers).values({
      awardCertificateId: row.id,
      userId: input.userId,
      addedBy: input.userId,
      source: "upload",
      status: "pending",
    });
    if (candidates.length > 0) {
      await tx
        .insert(awardCertificateMembers)
        .values(
          candidates.map((userId) => ({
            awardCertificateId: row.id,
            userId,
            addedBy: input.userId,
            source: "owner_added",
            status: "pending",
          } as const)),
        );
    }

    return { id: row.id };
  });
}

/**
 * 更新个人奖状（范围/等级/年份/展示文案）：仅上传者可改。
 * 实际变更才退回待审核并隐藏首页展示，保留上次审核痕迹；重复保存不写入。
 */
export async function updateMyAwardLevel(
  awardId: string,
  ownerId: string,
  input: {
    awardScope: string;
    awardLevel: string;
    awardLevelText: string | null;
    awardYear: number;
  },
): Promise<boolean> {
  const db = assertDb();

  return db.transaction(async (tx) => {
    const [award] = await tx
      .select({
        id: awardCertificates.id,
        userId: awardCertificates.userId,
        status: awardCertificates.status,
        awardScope: awardCertificates.awardScope,
        awardLevel: awardCertificates.awardLevel,
        awardLevelText: awardCertificates.awardLevelText,
        awardYear: awardCertificates.awardYear,
      })
      .from(awardCertificates)
      .where(eq(awardCertificates.id, awardId))
      .limit(1)
      .for("update");

    if (!award) {
      throw new Error("奖状记录不存在。");
    }
    if (award.userId !== ownerId) {
      throw new Error("无权操作该奖状记录。");
    }

    if (award.awardScope === input.awardScope &&
        award.awardLevel === input.awardLevel &&
        award.awardLevelText === input.awardLevelText &&
        award.awardYear === input.awardYear) {
      return false;
    }

    await tx
      .update(awardCertificates)
      .set({
        awardScope: input.awardScope,
        awardLevel: input.awardLevel,
        awardLevelText: input.awardLevelText,
        awardYear: input.awardYear,
        updatedAt: new Date(),
      })
      .where(eq(awardCertificates.id, awardId));

    // 已通过/已驳回的奖状变更获奖等级 → 退回待审核：公开墙立即隐藏，需管理员重新审核。
    if (award.status !== "pending") {
      await tx
        .update(awardCertificates)
        .set({
          status: "pending",
          showOnHomepage: false,
          updatedAt: new Date(),
        })
        .where(eq(awardCertificates.id, awardId));
    }
    return true;
  });
}

export async function addAwardMembers(
  awardId: string,
  memberIds: string[],
  ownerId: string,
): Promise<AwardMemberRow[]> {
  const db = assertDb();

  // 上传者始终是奖状获奖成员之一：candidates 恒定包含 ownerId，
  // 上传与后续添加成员时都会自动补上（或自愈缺失的）owner 成员行。
  const candidates = [...new Set([ownerId, ...memberIds])].filter((id) => id);
  if (candidates.length === 0) {
    return listAwardMembers(awardId);
  }

  await db.transaction(async (tx) => {
    // 行锁串行化变更并重查归属：与删除/审核并发时不产生脏名单。
    const [award] = await tx
      .select({
        id: awardCertificates.id,
        userId: awardCertificates.userId,
        status: awardCertificates.status,
      })
      .from(awardCertificates)
      .where(eq(awardCertificates.id, awardId))
      .limit(1)
      .for("update");

    if (!award) {
      throw new Error("奖状记录不存在。");
    }
    if (award.userId !== ownerId) {
      throw new Error("无权操作该奖状记录。");
    }

    // 写入边界与成员搜索一致：账号必须存在且 active；任一不存在/停用即整体拒绝，不静默忽略。
    const foundUsers = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.id, candidates), eq(users.status, "active")));
    const validIds = foundUsers.map((row) => row.id);
    if (validIds.length !== candidates.length) {
      throw new Error("部分成员账号不存在或已停用。");
    }

    // 重新关联已移除（软删除）的成员：reactivate 同一行并更新 addedBy，保留历史审计。
    await tx
      .update(awardCertificateMembers)
      .set({
        status: "pending",
        removedAt: null,
        addedBy: ownerId,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(awardCertificateMembers.awardCertificateId, awardId),
          inArray(awardCertificateMembers.userId, validIds),
          eq(awardCertificateMembers.status, "removed"),
        ),
      );

    await tx
      .insert(awardCertificateMembers)
      .values(
        validIds.map((userId) => ({
          awardCertificateId: awardId,
          userId,
          addedBy: ownerId,
          source: userId === ownerId ? "upload" : "owner_added",
          status: "pending",
        } as const)),
      )
      .onConflictDoNothing();

    // 已批准奖状变更成员名单 → 退回待审核：公开墙立即隐藏，需管理员重新审核。
    // 保留 reviewerId/reviewComment/reviewedAt 作为上一次审核的审计痕迹。
    if (award.status === "approved") {
      await tx
        .update(awardCertificates)
        .set({
          status: "pending",
          showOnHomepage: false,
          updatedAt: new Date(),
        })
        .where(eq(awardCertificates.id, awardId));
    }
  });

  return listAwardMembers(awardId);
}

export async function removeAwardMember(
  awardId: string,
  memberId: string,
  ownerId: string,
): Promise<AwardMemberRow[]> {
  const db = assertDb();

  await db.transaction(async (tx) => {
    const [award] = await tx
      .select({
        id: awardCertificates.id,
        userId: awardCertificates.userId,
        status: awardCertificates.status,
      })
      .from(awardCertificates)
      .where(eq(awardCertificates.id, awardId))
      .limit(1)
      .for("update");

    if (!award) {
      throw new Error("奖状记录不存在。");
    }
    if (award.userId !== ownerId) {
      throw new Error("无权操作该奖状记录。");
    }
    if (memberId === ownerId) {
      throw new Error("上传者作为奖状成员不可移除。");
    }

    // 软删除保留审计；成员被移除后可被重新关联（reactivate）。
    const [removed] = await tx
      .update(awardCertificateMembers)
      .set({
        status: "removed",
        removedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(awardCertificateMembers.awardCertificateId, awardId),
          eq(awardCertificateMembers.userId, memberId),
          ne(awardCertificateMembers.status, "removed"),
        ),
      )
      .returning({ id: awardCertificateMembers.id });

    // 已批准奖状变更成员名单 → 退回待审核（与 addAwardMembers 同策略，保留审核痕迹）。
    if (removed && award.status === "approved") {
      await tx
        .update(awardCertificates)
        .set({
          status: "pending",
          showOnHomepage: false,
          updatedAt: new Date(),
        })
        .where(eq(awardCertificates.id, awardId));
    }
  });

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
