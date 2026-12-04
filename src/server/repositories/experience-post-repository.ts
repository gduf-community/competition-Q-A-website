import type { ExperiencePostStatus, ExperiencePostRow, ExperiencePostForReviewRow, PublishedExperiencePostByCompetitionRow } from "@/lib/contracts/profiles";
import type { ExperiencePostSummaryRow } from "@/lib/contracts/profiles";
export type { ExperiencePostStatus, ExperiencePostRow, ExperiencePostForReviewRow, PublishedExperiencePostByCompetitionRow } from "@/lib/contracts/profiles";
import { eq, and, desc, sql, getTableColumns } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { experiencePosts, users } from "@/lib/db/schema";
import { experiencePosts as mockExperience } from "@/lib/mock-data";
import { normalizeUploadPublicUrl } from "@/lib/storage/public-url";
import {
  resolveRichTextContent,
  type StoredRichTextContent,
} from "@/lib/storage/rich-text";

export interface CreateExperiencePostInput {
  competitionId?: string | null;
  competitionTitle?: string | null;
  title: string;
  content?: string;
  awardLevel?: string | null;
  coverImage?: string | null;
}

export interface UpdateExperiencePostInput {
  title?: string;
  content?: string;
  awardLevel?: string | null;
  coverImage?: string | null;
}

async function toRow(r: typeof experiencePosts.$inferSelect): Promise<ExperiencePostRow> {
  return {
    id: r.id,
    userId: r.userId,
    competitionId: r.competitionId,
    competitionTitle: r.competitionTitle,
    title: r.title,
    content: await resolveRichTextContent({
      entityType: "experience_post", entityId: r.id,
      storageKey: r.contentStorageKey,
      fallbackPlainText: r.content,
    }),
    awardLevel: r.awardLevel,
    coverImage: r.coverImage,
    status: r.status,
    reviewComment: r.reviewComment,
    publishedAt: r.publishedAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function assertDb() {
  if (isDemoDataEnabled()) {
    throw new Error("数据库未配置。");
  }
  return getDb();
}

const postSummaryColumns = {
  id: experiencePosts.id, userId: experiencePosts.userId,
  competitionId: experiencePosts.competitionId, competitionTitle: experiencePosts.competitionTitle,
  title: experiencePosts.title, excerpt: sql<string>`left(${experiencePosts.content}, 120)`,
  awardLevel: experiencePosts.awardLevel, coverImage: experiencePosts.coverImage,
  status: experiencePosts.status, reviewComment: experiencePosts.reviewComment,
  publishedAt: experiencePosts.publishedAt, createdAt: experiencePosts.createdAt, updatedAt: experiencePosts.updatedAt,
};

export async function listMyExperiencePosts(
  userId: string,
): Promise<ExperiencePostSummaryRow[]> {
  const db = assertDb();
  return db.select(postSummaryColumns).from(experiencePosts).where(eq(experiencePosts.userId, userId)).orderBy(desc(experiencePosts.updatedAt));
}

export async function getMyExperiencePost(
  userId: string,
  postId: string,
): Promise<ExperiencePostRow | null> {
  const db = assertDb();
  const row = await db.query.experiencePosts.findFirst({
    where: and(
      eq(experiencePosts.id, postId),
      eq(experiencePosts.userId, userId),
    ),
  });
  return row ? toRow(row) : null;
}

type StoredPostInput = Omit<CreateExperiencePostInput, "content"> & { content: Pick<StoredRichTextContent, "plainText" | "storageKey"> };
export async function getExperienceWriteState(userId: string, postId: string) {
  const [row] = await assertDb().select({ ...getTableColumns(experiencePosts), version: sql<string>`xmin::text` })
    .from(experiencePosts).where(and(eq(experiencePosts.id, postId), eq(experiencePosts.userId, userId)));
  return row;
}
export async function createExperiencePostRecord(id: string, userId: string, input: StoredPostInput) {
  await assertDb().insert(experiencePosts).values({
    id, userId, competitionId: input.competitionId ?? null, competitionTitle: input.competitionTitle ?? null,
    title: input.title, content: input.content.plainText, contentStorageKey: input.content.storageKey,
    awardLevel: input.awardLevel ?? null, coverImage: input.coverImage ?? null,
  });
}
export async function updateExperiencePostRecord(userId: string, postId: string, version: string, input: Partial<StoredPostInput>) {
  const rows = await assertDb().update(experiencePosts).set({
    title: input.title, awardLevel: input.awardLevel, coverImage: input.coverImage,
    content: input.content?.plainText, contentStorageKey: input.content?.storageKey, updatedAt: new Date(),
  }).where(and(eq(experiencePosts.id, postId), eq(experiencePosts.userId, userId), sql`xmin::text = ${version}`)).returning({ id: experiencePosts.id });
  return rows.length > 0;
}

export async function submitExperiencePost(
  userId: string,
  postId: string,
): Promise<void> {
  const db = assertDb();
  const existing = await getMyExperiencePost(userId, postId);
  if (!existing) throw new Error("文章不存在。");
  if (existing.status !== "draft") {
    throw new Error("仅草稿状态可提交审核。");
  }
  await db
    .update(experiencePosts)
    .set({ status: "pending_review", updatedAt: new Date() })
    .where(
      and(eq(experiencePosts.id, postId), eq(experiencePosts.userId, userId)),
    );
}

export async function withdrawExperiencePost(
  userId: string,
  postId: string,
): Promise<void> {
  const db = assertDb();
  const existing = await getMyExperiencePost(userId, postId);
  if (!existing) throw new Error("文章不存在。");
  if (existing.status === "draft") {
    return;
  }
  await db
    .update(experiencePosts)
    .set({ status: "draft", updatedAt: new Date() })
    .where(
      and(eq(experiencePosts.id, postId), eq(experiencePosts.userId, userId)),
    );
}

export async function offlineExperiencePost(
  userId: string,
  postId: string,
): Promise<void> {
  const db = assertDb();
  const existing = await getMyExperiencePost(userId, postId);
  if (!existing) throw new Error("文章不存在。");
  if (existing.status !== "published") {
    throw new Error("仅已发布的文章可下线。");
  }
  await db
    .update(experiencePosts)
    .set({ status: "offline", updatedAt: new Date() })
    .where(
      and(eq(experiencePosts.id, postId), eq(experiencePosts.userId, userId)),
    );
}

export async function deleteExperiencePost(
  userId: string,
  postId: string,
): Promise<void> {
  const db = assertDb();
  const existing = await getMyExperiencePost(userId, postId);
  if (!existing) throw new Error("文章不存在。");
  await db
    .delete(experiencePosts)
    .where(
      and(eq(experiencePosts.id, postId), eq(experiencePosts.userId, userId)),
    );
}

export async function getPublishedPostsForUser(
  userId: string,
): Promise<ExperiencePostSummaryRow[]> {
  const db = assertDb();
  return db.select(postSummaryColumns).from(experiencePosts).where(and(eq(experiencePosts.userId, userId), eq(experiencePosts.status, "published"))).orderBy(desc(experiencePosts.publishedAt));
}

export async function getPublishedPostById(
  postId: string,
): Promise<ExperiencePostRow | null> {
  const db = assertDb();
  const row = await db.query.experiencePosts.findFirst({
    where: and(
      eq(experiencePosts.id, postId),
      eq(experiencePosts.status, "published"),
    ),
  });
  return row ? toRow(row) : null;
}

export async function listPublishedPostsByCompetition(
  competitionId: string,
  limit = 6,
): Promise<Array<Omit<PublishedExperiencePostByCompetitionRow, "content"> & { excerpt: string }>> {
  if (!competitionId) return [];

  if (isDemoDataEnabled()) {
    return mockExperience
      .filter(
        (post) => post.isPublished && post.competitionId === competitionId,
      )
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
      .slice(0, limit)
      .map((post) => ({
        id: post.id,
        userId: post.userId,
        userName: post.userName,
        competitionId: post.competitionId,
        competitionTitle: post.competitionTitle || null,
        title: post.title,
        excerpt: post.content.replace(/<[^>]*>/g, " ").slice(0, 120),
        awardLevel: post.awardLevel || null,
        coverImage: post.coverImage,
        publishedAt: post.publishedAt,
      }));
  }

  const db = getDb();
  const rows = await db
    .select({
      post: postSummaryColumns,
      userName: users.name,
    })
    .from(experiencePosts)
    .innerJoin(users, eq(experiencePosts.userId, users.id))
    .where(
      and(
        eq(experiencePosts.status, "published"),
        eq(experiencePosts.competitionId, competitionId),
      ),
    )
    .orderBy(desc(experiencePosts.publishedAt), desc(experiencePosts.createdAt))
    .limit(limit);

  return rows.map(({ post }, index) => ({
    id: post.id,
    userId: post.userId,
    userName: rows[index]!.userName,
    competitionId: post.competitionId,
    competitionTitle: post.competitionTitle,
    title: post.title,
    excerpt: post.excerpt,
    awardLevel: post.awardLevel,
    coverImage: post.coverImage,
    publishedAt: post.publishedAt
      ? post.publishedAt.toISOString().slice(0, 10)
      : post.createdAt.toISOString().slice(0, 10),
  }));
}

// --- Admin functions ---

export async function listForReview(
  statusFilter?: ExperiencePostStatus,
): Promise<Array<ExperiencePostSummaryRow & Pick<ExperiencePostForReviewRow, "userName" | "userImage">>> {
  const db = assertDb();
  const where = statusFilter
    ? eq(experiencePosts.status, statusFilter)
    : undefined;
  const rows = await db
    .select({
      post: postSummaryColumns,
      userName: users.name,
      userImage: users.image,
    })
    .from(experiencePosts)
    .innerJoin(users, eq(experiencePosts.userId, users.id))
    .where(where)
    .orderBy(desc(experiencePosts.updatedAt));

  return rows.map(row => ({ ...row.post, userName: row.userName, userImage: normalizeUploadPublicUrl(row.userImage) }));
}

export async function getExperiencePostForReview(id: string): Promise<ExperiencePostForReviewRow | null> {
  const [row] = await assertDb().select({ post: experiencePosts, userName: users.name, userImage: users.image })
    .from(experiencePosts).innerJoin(users, eq(experiencePosts.userId, users.id)).where(eq(experiencePosts.id, id));
  return row ? { ...await toRow(row.post), userName: row.userName, userImage: normalizeUploadPublicUrl(row.userImage) } : null;
}

export async function reviewPost(
  postId: string,
  action: "approve" | "reject",
  reviewerId: string,
  comment?: string,
): Promise<void> {
  const db = assertDb();
  const row = await db.query.experiencePosts.findFirst({
    where: eq(experiencePosts.id, postId),
  });
  if (!row) throw new Error("文章不存在。");
  if (row.status !== "pending_review") {
    throw new Error("仅待审核的文章可审核。");
  }

  const now = new Date();
  if (action === "approve") {
    await db
      .update(experiencePosts)
      .set({
        status: "published",
        reviewerId,
        reviewComment: comment ?? null,
        reviewedAt: now,
        publishedAt: now,
        updatedAt: now,
      })
      .where(eq(experiencePosts.id, postId));
  } else {
    await db
      .update(experiencePosts)
      .set({
        status: "draft",
        reviewerId,
        reviewComment: comment ?? "审核未通过",
        reviewedAt: now,
        updatedAt: now,
      })
      .where(eq(experiencePosts.id, postId));
  }
}

export async function adminOfflinePost(
  postId: string,
  reviewerId: string,
  comment?: string,
): Promise<void> {
  const db = assertDb();
  const row = await db.query.experiencePosts.findFirst({
    where: eq(experiencePosts.id, postId),
  });
  if (!row) throw new Error("文章不存在。");
  if (row.status !== "published") {
    throw new Error("仅已发布的文章可强制下线。");
  }
  await db
    .update(experiencePosts)
    .set({
      status: "offline",
      reviewerId,
      reviewComment: comment ?? "管理员强制下线",
      reviewedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(experiencePosts.id, postId));
}
