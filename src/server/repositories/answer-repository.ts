import { and, asc, count, desc, eq, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { mockAnswers, mockQuestions } from "@/lib/mock-data";
import { answers, questions, users } from "@/lib/db/schema";
import { normalizeUploadPublicUrl } from "@/lib/storage/public-url";

import type { AnswerWithAuthor } from "@/lib/contracts/questions";
export type { AnswerWithAuthor } from "@/lib/contracts/questions";

export interface CreateAnswerInput {
  questionId: string;
  authorId: string;
  body: string;
}

function formatRow(
  row: typeof answers.$inferSelect,
  authorName: string,
  authorImage: string | null,
): AnswerWithAuthor {
  return {
    id: row.id,
    questionId: row.questionId,
    authorId: row.authorId,
    authorName,
    authorImage: normalizeUploadPublicUrl(authorImage),
    body: row.body,
    isAccepted: row.isAccepted,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listAnswersByQuestion(
  questionId: string,
): Promise<AnswerWithAuthor[]> {
  if (isDemoDataEnabled()) {
    return mockAnswers
      .filter((item) => item.questionId === questionId)
      .sort((a, b) => {
        if (a.isAccepted !== b.isAccepted) return a.isAccepted ? -1 : 1;
        return a.createdAt.localeCompare(b.createdAt);
      })
      .map((item) => ({ ...item, authorImage: item.authorImage ?? null }));
  }

  const db = getDb();
  const rows = await db
    .select({
      answer: answers,
      authorName: users.name,
      authorImage: users.image,
    })
    .from(answers)
    .innerJoin(users, eq(answers.authorId, users.id))
    .where(eq(answers.questionId, questionId))
    .orderBy(desc(answers.isAccepted), asc(answers.createdAt));

  return rows.map((row) =>
    formatRow(row.answer, row.authorName, row.authorImage),
  );
}

export async function listAnswerPage(questionId: string, page: number, pageSize: number) {
  const offset = (page - 1) * pageSize;
  if (isDemoDataEnabled()) {
    const all = (await listAnswersByQuestion(questionId)).sort((a, b) => Number(b.isAccepted) - Number(a.isAccepted) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    return { answers: all.slice(offset, offset + pageSize), total: all.length, page, pageSize, hasMore: offset + pageSize < all.length };
  }
  return getDb().transaction(async tx => {
    const where = eq(answers.questionId, questionId);
    const [total] = await tx.select({ value: count() }).from(answers).where(where);
    const rows = await tx.select({ answer: answers, authorName: users.name, authorImage: users.image })
      .from(answers).innerJoin(users, eq(answers.authorId, users.id)).where(where)
      .orderBy(desc(answers.isAccepted), asc(answers.createdAt), asc(answers.id)).limit(pageSize).offset(offset);
    return { answers: rows.map(row => formatRow(row.answer, row.authorName, row.authorImage)),
      total: total.value, page, pageSize, hasMore: offset + pageSize < total.value };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function getAnswerById(
  answerId: string,
): Promise<AnswerWithAuthor | null> {
  if (isDemoDataEnabled()) {
    const record = mockAnswers.find((item) => item.id === answerId);
    return record ? { ...record, authorImage: record.authorImage ?? null } : null;
  }

  const db = getDb();
  const rows = await db
    .select({
      answer: answers,
      authorName: users.name,
      authorImage: users.image,
    })
    .from(answers)
    .innerJoin(users, eq(answers.authorId, users.id))
    .where(eq(answers.id, answerId))
    .limit(1);

  if (rows.length === 0) {
    return null;
  }

  return formatRow(rows[0].answer, rows[0].authorName, rows[0].authorImage);
}

export async function createAnswer(input: CreateAnswerInput) {
  if (isDemoDataEnabled()) {
    const now = new Date().toISOString();
    const mock: AnswerWithAuthor = {
      id: `A-${Date.now()}`,
      questionId: input.questionId,
      authorId: input.authorId,
      authorName: "当前用户",
      authorImage: null,
      body: input.body,
      isAccepted: false,
      createdAt: now,
    };
    mockAnswers.push(mock);
    const question = mockQuestions.find((item) => item.id === input.questionId);
    if (question) {
      question.answerCount++;
    }
    return mock;
  }

  const db = getDb();
  return db.transaction(async (tx) => {
    const [question] = await tx.select({ status: questions.status }).from(questions).where(eq(questions.id, input.questionId)).for("update");
    if (!question) throw new Error("问题不存在。");
    if (question.status !== "open") throw new Error("该问题已关闭，无法回答。");
    const [row] = await tx
      .insert(answers)
      .values({
        questionId: input.questionId,
        authorId: input.authorId,
        body: input.body,
      })
      .returning();

    await tx
      .update(questions)
      .set({
        answerCount: sql`${questions.answerCount} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(questions.id, input.questionId));

    return row;
  });
}

export async function acceptAnswer(answerId: string, questionId: string) {
  if (isDemoDataEnabled()) {
    for (const answer of mockAnswers) {
      if (answer.questionId === questionId) {
        answer.isAccepted = false;
      }
    }
    const target = mockAnswers.find(
      (item) => item.id === answerId && item.questionId === questionId,
    );
    if (target) {
      target.isAccepted = true;
    }
    return target;
  }

  const db = getDb();
  return db.transaction(async (tx) => {
    // Serialize acceptance even when neither answer was previously accepted.
    const [question] = await tx.select({ id: questions.id }).from(questions).where(eq(questions.id, questionId)).for("update");
    if (!question) throw new Error("问题不存在。");
    const [target] = await tx.select({ id: answers.id }).from(answers).where(and(eq(answers.id, answerId), eq(answers.questionId, questionId)));
    if (!target) throw new Error("回答与问题不匹配。");
    await tx
      .update(answers)
      .set({ isAccepted: false, updatedAt: new Date() })
      .where(and(eq(answers.questionId, questionId), eq(answers.isAccepted, true)));

    const [row] = await tx
      .update(answers)
      .set({ isAccepted: true, updatedAt: new Date() })
      .where(and(eq(answers.id, answerId), eq(answers.questionId, questionId)))
      .returning();

    return row;
  });
}

export async function deleteAnswer(answerId: string, questionId: string) {
  if (isDemoDataEnabled()) {
    const index = mockAnswers.findIndex((item) => item.id === answerId);
    if (index >= 0) {
      mockAnswers.splice(index, 1);
      const question = mockQuestions.find((item) => item.id === questionId);
      if (question && question.answerCount > 0) {
        question.answerCount--;
      }
    }
    return { id: answerId };
  }

  const db = getDb();
  return db.transaction(async (tx) => {
    const [row] = await tx
      .delete(answers)
      .where(eq(answers.id, answerId))
      .returning({ id: answers.id });

    if (row) {
      await tx
        .update(questions)
        .set({
          answerCount: sql`greatest(${questions.answerCount} - 1, 0)`,
          updatedAt: new Date(),
        })
        .where(eq(questions.id, questionId));
    }

    return row;
  });
}
