import { questionCommandSchema, questionWriteLimits } from "@/lib/contracts/questions";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import type { PermissionActor } from "@/server/permissions/competition-permissions";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import {
  assertCanAcceptAnswer,
  assertCanAnswer,
  assertCanAskQuestion,
  assertCanComment,
  assertCanDeleteOwnContent,
  assertCanModerateQA,
} from "@/server/permissions/qa-permissions";
import {
  createQuestion,
  getQuestionById,
  updateQuestion,
  deleteQuestion,
  type UpdateQuestionInput,
} from "@/server/repositories/question-repository";
import { getCompetitionById } from "@/server/repositories/competition-repository";
import {
  createAnswer,
  acceptAnswer,
  deleteAnswer,
  getAnswerById,
} from "@/server/repositories/answer-repository";
import {
  createComment,
  deleteComment,
  getCommentById,
} from "@/server/repositories/question-comment-repository";

interface ActorWithId extends PermissionActor {
  userId: string;
}

export async function askQuestionService(input: {
  competitionId: string;
  title: string;
  body: string;
  actor: ActorWithId;
}) {
  assertCanAskQuestion(input.actor);
  const competition = await getCompetitionById(input.competitionId);
  if (!competition || competition.status === "draft") {
    throw new Error("比赛不存在或暂不可提问。");
  }
  return createQuestion({
    competitionId: input.competitionId,
    authorId: input.actor.userId,
    title: sanitizePlainText(input.title, { allowNewline: false }),
    body: sanitizePlainText(input.body),
  });
}

export async function answerQuestionService(input: {
  questionId: string;
  body: string;
  actor: ActorWithId;
}) {
  assertCanAnswer(input.actor);

  const question = await getQuestionById(input.questionId);
  if (!question) throw new Error("问题不存在。");
  if (question.status !== "open") throw new Error("该问题已关闭，无法回答。");

  return createAnswer({
    questionId: input.questionId,
    authorId: input.actor.userId,
    body: sanitizePlainText(input.body),
  });
}

export async function addCommentService(input: {
  questionId: string;
  answerId?: string | null;
  parentId?: string | null;
  body: string;
  actor: ActorWithId;
}) {
  assertCanComment(input.actor);

  const question = await getQuestionById(input.questionId);
  if (!question) throw new Error("问题不存在。");

  if (input.answerId) {
    const answer = await getAnswerById(input.answerId);
    if (!answer || answer.questionId !== input.questionId) {
      throw new Error("回答与问题不匹配。");
    }
  }
  if (input.parentId) {
    const parent = await getCommentById(input.parentId);
    if (
      !parent ||
      parent.questionId !== input.questionId ||
      parent.answerId !== (input.answerId ?? null)
    ) {
      throw new Error("父评论必须属于同一问题和回答。");
    }
  }

  return createComment({
    questionId: input.questionId,
    answerId: input.answerId,
    parentId: input.parentId,
    authorId: input.actor.userId,
    body: sanitizePlainText(input.body),
  });
}

export async function acceptAnswerService(input: {
  answerId: string;
  questionId: string;
  actor: ActorWithId;
}) {
  const question = await getQuestionById(input.questionId);
  if (!question) throw new Error("问题不存在。");

  const answer = await getAnswerById(input.answerId);
  if (!answer || answer.questionId !== input.questionId) {
    throw new Error("回答与问题不匹配。");
  }

  assertCanAcceptAnswer(input.actor, question.authorId);
  return acceptAnswer(input.answerId, input.questionId);
}

type ModerateAction = "close" | "reopen" | "hide" | "pin" | "unpin";

export async function moderateQuestionService(input: {
  questionId: string;
  competitionId: string;
  action: ModerateAction;
  actor: ActorWithId;
}) {
  const question = await getQuestionById(input.questionId);
  if (!question) throw new Error("问题不存在。");
  if (question.competitionId !== input.competitionId) {
    throw new Error("问题与比赛不匹配。");
  }

  assertCanModerateQA(input.actor, question.competitionId);

  const updates: UpdateQuestionInput = {};
  switch (input.action) {
    case "close":
      updates.status = "closed";
      break;
    case "reopen":
      updates.status = "open";
      break;
    case "hide":
      updates.status = "hidden";
      break;
    case "pin":
      updates.isPinned = true;
      break;
    case "unpin":
      updates.isPinned = false;
      break;
  }

  return updateQuestion(input.questionId, updates);
}

export async function deleteQuestionService(input: {
  questionId: string;
  competitionId: string;
  actor: ActorWithId;
}) {
  const question = await getQuestionById(input.questionId);
  if (!question) throw new Error("问题不存在。");
  if (question.competitionId !== input.competitionId) {
    throw new Error("问题与比赛不匹配。");
  }

  assertCanDeleteOwnContent(input.actor, question.authorId, question.competitionId);
  return deleteQuestion(input.questionId);
}

export async function deleteAnswerService(input: {
  answerId: string;
  questionId: string;
  competitionId: string;
  actor: ActorWithId;
}) {
  const question = await getQuestionById(input.questionId);
  if (!question) throw new Error("问题不存在。");
  if (question.competitionId !== input.competitionId) {
    throw new Error("问题与比赛不匹配。");
  }

  const answer = await getAnswerById(input.answerId);
  if (!answer) throw new Error("回答不存在。");
  if (answer.questionId !== input.questionId) {
    throw new Error("回答与问题不匹配。");
  }

  assertCanDeleteOwnContent(input.actor, answer.authorId, question.competitionId);
  return deleteAnswer(input.answerId, input.questionId);
}

export async function deleteCommentService(input: {
  commentId: string;
  competitionId: string;
  actor: ActorWithId;
}) {
  const comment = await getCommentById(input.commentId);
  if (!comment) throw new Error("评论不存在。");

  const question = await getQuestionById(comment.questionId);
  if (!question) throw new Error("问题不存在。");
  if (question.competitionId !== input.competitionId) {
    throw new Error("评论与比赛不匹配。");
  }

  assertCanDeleteOwnContent(input.actor, comment.authorId, question.competitionId);
  return deleteComment(input.commentId);
}

// Both the legacy Action and HTTP adapters pass a server-resolved actor here.
export async function executeQuestionCommand(input: unknown, actor: ActorWithId) {
  if (!actor.userId) throw new Error("请先登录。");
  const payload = questionCommandSchema.parse(input);
  const limit = payload.operation === "ask" || payload.operation === "answer" || payload.operation === "comment"
    ? questionWriteLimits[payload.operation] : null;
  if (limit) await enforceRateLimit({ ...limit, key: `user:${actor.userId}` });
  if ("questionId" in payload) {
    const question = await getQuestionById(payload.questionId);
    if (!question || question.competitionId !== payload.competitionId) throw new Error("问题与比赛不匹配。");
    if (["answer", "comment", "accept"].includes(payload.operation) && question.status === "hidden") {
      assertCanModerateQA(actor, question.competitionId);
    }
  }
  // Preserve the narrower legacy delete-entry permission, including secondary roles.
  if (["moderate", "deleteQuestion", "deleteAnswer", "deleteComment"].includes(payload.operation)) {
    assertCanModerateQA(actor, payload.competitionId);
  }
  switch (payload.operation) {
    case "ask": return askQuestionService({ ...payload, actor });
    case "answer": return answerQuestionService({ ...payload, actor });
    case "comment": return addCommentService({ ...payload, actor });
    case "accept": return acceptAnswerService({ ...payload, actor });
    case "moderate": return moderateQuestionService({ ...payload, actor });
    case "deleteQuestion": return deleteQuestionService({ ...payload, actor });
    case "deleteAnswer": return deleteAnswerService({ ...payload, actor });
    case "deleteComment": return deleteCommentService({ ...payload, actor });
  }
}
