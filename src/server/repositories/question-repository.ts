import { and, desc, eq, ne, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import type { QuestionStatus } from "@/lib/types";
import { mockQuestions } from "@/lib/mock-data";
import { questions, users } from "@/lib/db/schema";
import { normalizeUploadPublicUrl } from "@/lib/storage/public-url";

export interface QuestionWithAuthor {
  id: string;
  competitionId: string;
  authorId: string;
  authorName: string;
  authorImage?: string | null;
  title: string;
  body: string;
  status: QuestionStatus;
  isPinned: boolean;
  answerCount: number;
  createdAt: string;
}

export interface CreateQuestionInput {
  competitionId: string;
  authorId: string;
  title: string;
  body: string;
}

export interface UpdateQuestionInput {
  title?: string;
  body?: string;
  status?: QuestionStatus;
  isPinned?: boolean;
}

function formatRow(
  row: typeof questions.$inferSelect,
  authorName: string,
  authorImage: string | null,
): QuestionWithAuthor {
  return {
    id: row.id,
    competitionId: row.competitionId,
    authorId: row.authorId,
    authorName,
    authorImage: normalizeUploadPublicUrl(authorImage),
    title: row.title,
    body: row.body,
    status: row.status as QuestionStatus,
    isPinned: row.isPinned,
    answerCount: row.answerCount,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listQuestionsByCompetition(
  competitionId: string,
  options?: { includeHidden?: boolean; limit?: number; offset?: number },
): Promise<QuestionWithAuthor[]> {
  if (isDemoDataEnabled()) {
    let result = mockQuestions.filter((item) => item.competitionId === competitionId);
    if (!options?.includeHidden) {
      result = result.filter((item) => item.status !== "hidden");
    }
    result.sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      return b.createdAt.localeCompare(a.createdAt);
    });
    if (options?.offset) result = result.slice(options.offset);
    if (options?.limit) result = result.slice(0, options.limit);
    return result.map((item) => ({ ...item, authorImage: item.authorImage ?? null }));
  }

  const db = getDb();
  const conditions = [eq(questions.competitionId, competitionId)];
  if (!options?.includeHidden) {
    conditions.push(ne(questions.status, "hidden"));
  }

  const rows = await db
    .select({
      question: questions,
      authorName: users.name,
      authorImage: users.image,
    })
    .from(questions)
    .innerJoin(users, eq(questions.authorId, users.id))
    .where(and(...conditions))
    .orderBy(desc(questions.isPinned), desc(questions.createdAt))
    .limit(options?.limit ?? 2147483647)
    .offset(options?.offset ?? 0);

  return rows.map((row) =>
    formatRow(row.question, row.authorName, row.authorImage),
  );
}

export async function getQuestionById(
  id: string,
): Promise<QuestionWithAuthor | null> {
  if (isDemoDataEnabled()) {
    const record = mockQuestions.find((item) => item.id === id);
    return record ? { ...record, authorImage: record.authorImage ?? null } : null;
  }

  const db = getDb();
  const rows = await db
    .select({
      question: questions,
      authorName: users.name,
      authorImage: users.image,
    })
    .from(questions)
    .innerJoin(users, eq(questions.authorId, users.id))
    .where(eq(questions.id, id))
    .limit(1);

  if (rows.length === 0) {
    return null;
  }
  return formatRow(rows[0].question, rows[0].authorName, rows[0].authorImage);
}

export async function getQuestionSummaryByCompetition(
  competitionId: string,
  limit = 5,
): Promise<QuestionWithAuthor[]> {
  if (isDemoDataEnabled()) {
    return mockQuestions
      .filter(
        (item) => item.competitionId === competitionId && item.status !== "hidden",
      )
      .sort((a, b) => {
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        return b.createdAt.localeCompare(a.createdAt);
      })
      .slice(0, limit)
      .map((item) => ({ ...item, authorImage: item.authorImage ?? null }));
  }

  const db = getDb();
  const rows = await db
    .select({
      question: questions,
      authorName: users.name,
      authorImage: users.image,
    })
    .from(questions)
    .innerJoin(users, eq(questions.authorId, users.id))
    .where(
      and(
        eq(questions.competitionId, competitionId),
        ne(questions.status, "hidden"),
      ),
    )
    .orderBy(desc(questions.isPinned), desc(questions.createdAt))
    .limit(limit);

  return rows.map((row) =>
    formatRow(row.question, row.authorName, row.authorImage),
  );
}

export async function countQuestionsByCompetition(
  competitionId: string,
): Promise<number> {
  if (isDemoDataEnabled()) {
    return mockQuestions.filter(
      (item) => item.competitionId === competitionId && item.status !== "hidden",
    ).length;
  }

  const db = getDb();
  const result = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(questions)
    .where(
      and(
        eq(questions.competitionId, competitionId),
        ne(questions.status, "hidden"),
      ),
    );

  return result[0]?.count ?? 0;
}

export async function createQuestion(input: CreateQuestionInput) {
  if (isDemoDataEnabled()) {
    const now = new Date().toISOString();
    const mock: QuestionWithAuthor = {
      id: `Q-${Date.now()}`,
      competitionId: input.competitionId,
      authorId: input.authorId,
      authorName: "当前用户",
      authorImage: null,
      title: input.title,
      body: input.body,
      status: "open",
      isPinned: false,
      answerCount: 0,
      createdAt: now,
    };
    mockQuestions.unshift(mock);
    return mock;
  }

  const db = getDb();
  const [row] = await db
    .insert(questions)
    .values({
      competitionId: input.competitionId,
      authorId: input.authorId,
      title: input.title,
      body: input.body,
    })
    .returning();
  return row;
}

export async function updateQuestion(id: string, input: UpdateQuestionInput) {
  if (isDemoDataEnabled()) {
    const record = mockQuestions.find((item) => item.id === id);
    if (record) {
      Object.assign(record, input);
    }
    return record;
  }

  const db = getDb();
  const [row] = await db
    .update(questions)
    .set({
      ...input,
      updatedAt: new Date(),
    })
    .where(eq(questions.id, id))
    .returning();
  return row;
}

export async function deleteQuestion(id: string) {
  if (isDemoDataEnabled()) {
    const index = mockQuestions.findIndex((item) => item.id === id);
    if (index >= 0) {
      mockQuestions.splice(index, 1);
    }
    return { id };
  }

  const db = getDb();
  const [row] = await db
    .delete(questions)
    .where(eq(questions.id, id))
    .returning({ id: questions.id });
  return row;
}
