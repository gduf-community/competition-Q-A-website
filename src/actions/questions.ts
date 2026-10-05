"use server";

import { revalidatePath } from "next/cache";
import { questionCommandSchema, type QuestionCommand } from "@/lib/contracts/questions";
import { getSessionUser } from "@/lib/auth/session";
import { executeQuestionCommand } from "@/server/services/question-service";

async function run(operation: QuestionCommand["operation"], input: unknown) {
  const payload = questionCommandSchema.parse({ ...(input && typeof input === "object" ? input : {}), operation });
  const session = await getSessionUser();
  if (!session.id) throw new Error("请先登录。");
  const result = await executeQuestionCommand(payload, { userId: session.id, role: session.role,
    roles: session.roles, scopedCompetitionIds: session.scopedCompetitionIds });
  revalidatePath(`/competitions/${payload.competitionId}`);
  revalidatePath(`/competitions/${payload.competitionId}/questions`);
  if ("questionId" in payload) revalidatePath(`/competitions/${payload.competitionId}/questions/${payload.questionId}`);
  return result;
}

export async function askQuestionAction(input: unknown) { return run("ask", input); }
export async function answerQuestionAction(input: unknown) { return run("answer", input); }
export async function addCommentAction(input: unknown) { return run("comment", input); }
export async function acceptAnswerAction(input: unknown) { return run("accept", input); }
export async function moderateQuestionAction(input: unknown) { return run("moderate", input); }
export async function deleteQuestionAction(input: unknown) { await run("deleteQuestion", input); }
export async function deleteAnswerAction(input: unknown) { await run("deleteAnswer", input); }
export async function deleteCommentAction(input: unknown) { await run("deleteComment", input); }
