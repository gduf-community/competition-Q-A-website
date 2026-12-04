import { withApiGuard } from "@/lib/security/api-guard";
import { assertCanAcceptAnswer, assertCanModerateQA } from "@/server/permissions/qa-permissions";
import { getCompetitionById } from "@/server/repositories/competition-repository";
import { getQuestionById } from "@/server/repositories/question-repository";
import { getAnswerById, listAnswerPage, listAnswersByQuestion } from "@/server/repositories/answer-repository";
import { countCommentsByAnswer, getCommentById, listCommentPage, listCommentsByQuestion } from "@/server/repositories/question-comment-repository";
import { z } from "zod";

const pageSchema = z.object({
  competitionId: z.string().min(1), paged: z.literal("1"),
  answerPage: z.coerce.number().int().min(1).max(50_001).default(1),
  answerPageSize: z.coerce.number().int().min(1).max(50).default(20),
  commentPage: z.coerce.number().int().min(1).max(50_001).default(1),
  commentPageSize: z.coerce.number().int().min(1).max(50).default(20),
  commentAnswerId: z.uuid().optional(), commentParentId: z.uuid().optional(),
}).strict().refine(query => (query.answerPage - 1) * query.answerPageSize <= 1_000_000 &&
  (query.commentPage - 1) * query.commentPageSize <= 1_000_000);

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withApiGuard(request, { scope: "api:questions:detail" }, async ({ sessionUser }) => {
    const { id } = await params;
    const searchParams = new URL(request.url).searchParams;
    const paged = searchParams.has("paged");
    const parsed = paged ? pageSchema.safeParse(Object.fromEntries(searchParams)) : null;
    if (paged && (!parsed?.success || [...searchParams.keys()].some(key => searchParams.getAll(key).length > 1))) {
      return Response.json({ message: "无效的问答分页参数。" }, { status: 400 });
    }
    const question = await getQuestionById(id);
    const competitionId = searchParams.get("competitionId");
    if (!question || !competitionId || question.competitionId !== competitionId) return Response.json({ message: "问题不存在。" }, { status: 404 });
    const competition = await getCompetitionById(competitionId);
    if (!competition || ["draft", "archived"].includes(competition.status)) return Response.json({ message: "问题不存在。" }, { status: 404 });
    let canModerate = false;
    if (sessionUser.id) {
      try { assertCanModerateQA(sessionUser, competitionId); canModerate = true; } catch { /* Keep the same 404 for hidden content. */ }
    }
    if (question.status === "hidden" && !canModerate) return Response.json({ message: "问题不存在。" }, { status: 404 });
    let canAccept = false;
    if (sessionUser.id) {
      try { assertCanAcceptAnswer({...sessionUser, userId: sessionUser.id}, question.authorId); canAccept = true; } catch { /* Capability only; every command checks again. */ }
    }
    if (parsed?.success) {
      const query = parsed.data;
      const commentAnswer = query.commentAnswerId ? await getAnswerById(query.commentAnswerId) : null;
      if (query.commentAnswerId && (!commentAnswer || commentAnswer.questionId !== id)) return Response.json({ message: "回答不存在。" }, { status: 404 });
      const commentParent = query.commentParentId ? await getCommentById(query.commentParentId) : null;
      if (query.commentParentId && (!commentParent || commentParent.questionId !== id || commentParent.answerId !== (query.commentAnswerId ?? null))) {
        return Response.json({ message: "评论不存在。" }, { status: 404 });
      }
      const [answerPage, commentPage] = await Promise.all([
        listAnswerPage(id, query.answerPage, query.answerPageSize),
        listCommentPage(id, query.commentAnswerId ?? null, query.commentParentId ?? null, query.commentPage, query.commentPageSize),
      ]);
      const commentCounts = await countCommentsByAnswer(id, answerPage.answers.map(answer => answer.id));
      return Response.json({ question, answers: answerPage.answers, comments: commentPage.comments, canModerate, canAccept,
        commentParent, commentAnswer, commentCounts, replyCounts: commentPage.replyCounts,
        pagination: {
          answers: { page: answerPage.page, pageSize: answerPage.pageSize, total: answerPage.total, hasMore: answerPage.hasMore },
          comments: { page: commentPage.page, pageSize: commentPage.pageSize, total: commentPage.total, hasMore: commentPage.hasMore,
            answerId: query.commentAnswerId ?? null, parentId: query.commentParentId ?? null },
        },
      });
    }
    const [answers, comments] = await Promise.all([listAnswersByQuestion(id), listCommentsByQuestion(id)]);
    return Response.json({ question, answers, comments, canModerate, canAccept });
  });
}
