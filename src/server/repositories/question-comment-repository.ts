import { and, asc, count, eq, inArray, isNull, or } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import type { QuestionCommentRecord } from "@/lib/types";
import { mockComments } from "@/lib/mock-data";
import { questionComments, users } from "@/lib/db/schema";
import { normalizeUploadPublicUrl } from "@/lib/storage/public-url";

import type { CommentWithAuthor } from "@/lib/contracts/questions";
export type { CommentWithAuthor } from "@/lib/contracts/questions";

export interface CreateCommentInput {
  questionId: string;
  answerId?: string | null;
  parentId?: string | null;
  authorId: string;
  body: string;
}

function formatRow(
  row: typeof questionComments.$inferSelect,
  authorName: string,
  authorImage: string | null,
): CommentWithAuthor {
  return {
    id: row.id,
    questionId: row.questionId,
    answerId: row.answerId,
    parentId: row.parentId,
    depth: row.depth,
    authorId: row.authorId,
    authorName,
    authorImage: normalizeUploadPublicUrl(authorImage),
    body: row.body,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listCommentsByQuestion(
  questionId: string,
  answerId?: string | null,
): Promise<CommentWithAuthor[]> {
  if (isDemoDataEnabled()) {
    return mockComments
      .filter((comment) => {
        if (comment.questionId !== questionId) return false;
        if (answerId !== undefined) return comment.answerId === answerId;
        return true;
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((comment) => ({ ...comment, authorImage: comment.authorImage ?? null }));
  }

  const db = getDb();
  const conditions = [eq(questionComments.questionId, questionId)];
  if (answerId !== undefined) {
    if (answerId === null) {
      conditions.push(isNull(questionComments.answerId));
    } else {
      conditions.push(eq(questionComments.answerId, answerId));
    }
  }

  const rows = await db
    .select({
      comment: questionComments,
      authorName: users.name,
      authorImage: users.image,
    })
    .from(questionComments)
    .innerJoin(users, eq(questionComments.authorId, users.id))
    .where(and(...conditions))
    .orderBy(asc(questionComments.createdAt));

  return rows.map((row) =>
    formatRow(row.comment, row.authorName, row.authorImage),
  );
}

/** Page direct children; expanding a reply uses its id as parentId. */
export async function listCommentPage(questionId: string, answerId: string | null, parentId: string | null, page: number, pageSize: number) {
  const offset = (page - 1) * pageSize;
  if (isDemoDataEnabled()) {
    const all = (await listCommentsByQuestion(questionId, answerId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const children = all.filter(item => item.parentId === parentId);
    const comments = children.slice(offset, offset + pageSize);
    const replyCounts = Object.fromEntries(comments.map(item => [item.id, all.filter(child => child.parentId === item.id).length]));
    return { comments, replyCounts, total: children.length, page, pageSize, hasMore: offset + pageSize < children.length };
  }
  return getDb().transaction(async tx => {
    const scope = and(eq(questionComments.questionId, questionId), answerId === null ? isNull(questionComments.answerId) : eq(questionComments.answerId, answerId));
    const where = and(scope, parentId === null ? isNull(questionComments.parentId) : eq(questionComments.parentId, parentId));
    const [total] = await tx.select({ value: count() }).from(questionComments).where(where);
    const rows = await tx.select({ comment: questionComments, authorName: users.name, authorImage: users.image })
      .from(questionComments).innerJoin(users, eq(questionComments.authorId, users.id)).where(where)
      .orderBy(asc(questionComments.createdAt), asc(questionComments.id)).limit(pageSize).offset(offset);
    const ids = rows.map(row => row.comment.id);
    const counts = ids.length ? await tx.select({ parentId: questionComments.parentId, total: count() }).from(questionComments)
      .where(and(scope, inArray(questionComments.parentId, ids))).groupBy(questionComments.parentId) : [];
    return { comments: rows.map(row => formatRow(row.comment, row.authorName, row.authorImage)),
      replyCounts: Object.fromEntries(counts.map(row => [row.parentId!, row.total])),
      total: total.value, page, pageSize, hasMore: offset + pageSize < total.value };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function countCommentsByAnswer(questionId: string, answerIds: string[]) {
  if (isDemoDataEnabled()) {
    const counts: Record<string, number> = {};
    for (const comment of mockComments) if (comment.questionId === questionId && (comment.answerId === null || answerIds.includes(comment.answerId))) {
      const key = comment.answerId ?? "question";
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }
  const rows = await getDb().select({ answerId: questionComments.answerId, total: count() }).from(questionComments)
    .where(and(eq(questionComments.questionId, questionId), or(isNull(questionComments.answerId),
      answerIds.length ? inArray(questionComments.answerId, answerIds) : undefined)))
    .groupBy(questionComments.answerId);
  return Object.fromEntries(rows.map(row => [row.answerId ?? "question", row.total]));
}

export async function getCommentById(
  id: string,
): Promise<CommentWithAuthor | null> {
  if (isDemoDataEnabled()) {
    const record = mockComments.find((item) => item.id === id);
    return record ? { ...record, authorImage: record.authorImage ?? null } : null;
  }

  const db = getDb();
  const rows = await db
    .select({
      comment: questionComments,
      authorName: users.name,
      authorImage: users.image,
    })
    .from(questionComments)
    .innerJoin(users, eq(questionComments.authorId, users.id))
    .where(eq(questionComments.id, id))
    .limit(1);

  if (rows.length === 0) {
    return null;
  }

  return formatRow(rows[0].comment, rows[0].authorName, rows[0].authorImage);
}

export async function createComment(input: CreateCommentInput) {
  if (isDemoDataEnabled()) {
    let depth = 0;
    if (input.parentId) {
      const parent = mockComments.find((item) => item.id === input.parentId);
      if (!parent) {
        throw new Error("父评论不存在。");
      }
      if (
        parent.questionId !== input.questionId ||
        parent.answerId !== (input.answerId ?? null)
      ) {
        throw new Error("父评论必须属于同一问题和回答。");
      }
      depth = parent.depth + 1;
    }

    const mock: QuestionCommentRecord = {
      id: `C-${Date.now()}`,
      questionId: input.questionId,
      answerId: input.answerId ?? null,
      parentId: input.parentId ?? null,
      depth,
      authorId: input.authorId,
      authorName: "当前用户",
      authorImage: null,
      body: input.body,
      createdAt: new Date().toISOString(),
    };
    mockComments.push(mock);
    return mock;
  }

  const db = getDb();

  let depth = 0;
  if (input.parentId) {
    const [parent] = await db
      .select({
        depth: questionComments.depth,
        questionId: questionComments.questionId,
        answerId: questionComments.answerId,
      })
      .from(questionComments)
      .where(eq(questionComments.id, input.parentId))
      .limit(1);

    if (!parent) {
      throw new Error("父评论不存在。");
    }
    if (
      parent.questionId !== input.questionId ||
      parent.answerId !== (input.answerId ?? null)
    ) {
      throw new Error("父评论必须属于同一问题和回答。");
    }
    depth = parent.depth + 1;
  }

  const [row] = await db
    .insert(questionComments)
    .values({
      questionId: input.questionId,
      answerId: input.answerId ?? null,
      parentId: input.parentId ?? null,
      depth,
      authorId: input.authorId,
      body: input.body,
    })
    .returning();

  return row;
}

export async function deleteComment(id: string) {
  if (isDemoDataEnabled()) {
    const index = mockComments.findIndex((item) => item.id === id);
    if (index >= 0) {
      mockComments.splice(index, 1);
    }
    return { id };
  }

  const db = getDb();
  const [row] = await db
    .delete(questionComments)
    .where(eq(questionComments.id, id))
    .returning({ id: questionComments.id });
  return row;
}
