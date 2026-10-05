import { withApiGuard } from "@/lib/security/api-guard";
import { assertCanModerateQA } from "@/server/permissions/qa-permissions";
import { getCompetitionById } from "@/server/repositories/competition-repository";
import { getQuestionById } from "@/server/repositories/question-repository";
import { listAnswersByQuestion } from "@/server/repositories/answer-repository";
import { listCommentsByQuestion } from "@/server/repositories/question-comment-repository";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withApiGuard(request, { scope: "api:questions:detail" }, async ({ sessionUser }) => {
    const { id } = await params;
    const question = await getQuestionById(id);
    const competitionId = new URL(request.url).searchParams.get("competitionId");
    if (!question || !competitionId || question.competitionId !== competitionId) return Response.json({ message: "问题不存在。" }, { status: 404 });
    const competition = await getCompetitionById(competitionId);
    if (!competition || competition.status === "draft") return Response.json({ message: "问题不存在。" }, { status: 404 });
    let canModerate = false;
    if (sessionUser.id) {
      try { assertCanModerateQA(sessionUser, competitionId); canModerate = true; } catch { /* Keep the same 404 for hidden content. */ }
    }
    if (question.status === "hidden" && !canModerate) return Response.json({ message: "问题不存在。" }, { status: 404 });
    const [answers, comments] = await Promise.all([listAnswersByQuestion(id), listCommentsByQuestion(id)]);
    return Response.json({ question, answers, comments, canModerate });
  });
}
