import { and, asc, eq, isNull } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import type { QuestionCommentRecord } from "@/lib/types";
import { mockComments } from "@/lib/mock-data";
import { questionComments, users } from "@/lib/db/schema";
import { normalizeUploadPublicUrl } from "@/lib/storage/public-url";

export interface CommentWithAuthor {
  id: string;
  questionId: string;
  answerId: string | null;
  parentId: string | null;
  depth: number;
  authorId: string;
  authorName: string;
  authorImage?: string | null;
  body: string;
  createdAt: string;
}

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
