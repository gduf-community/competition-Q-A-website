import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { z } from "zod";
import { questionCommandSchema } from "@/lib/contracts/questions";
import { withApiGuard } from "@/lib/security/api-guard";
import { RateLimitConfigurationError, RateLimitExceededError } from "@/lib/security/rate-limit";
import { executeQuestionCommand } from "@/server/services/question-service";

const safeErrors = new Set(["请先登录。", "请先登录后再提问。", "请先登录后再回答。", "请先登录后再评论。",
  "比赛不存在或暂不可提问。", "问题不存在。", "问题与比赛不匹配。", "回答与问题不匹配。",
  "父评论必须属于同一问题和回答。", "该问题已关闭，无法回答。", "回答不存在。", "评论不存在。", "评论与比赛不匹配。"]);
const permissionErrors = new Set(["只有提问者或管理员可以采纳回答。", "当前角色无权管理该比赛的问答内容。",
  "只能删除自己发布的内容，或由管理员操作。"]);

export async function POST(request: Request) {
  return withApiGuard(request, { scope: "api:questions:commands", auth: true,
    onError(error) {
      if (error instanceof RateLimitExceededError) return NextResponse.json({ message: error.message },
        { status: 429, headers: { "Retry-After": String(error.retryAfterSeconds) } });
      if (error instanceof RateLimitConfigurationError) return NextResponse.json({ message: "安全限流服务暂不可用，请稍后重试。" }, { status: 503 });
      if (error instanceof z.ZodError || error instanceof SyntaxError) return NextResponse.json({ message: "问答参数不合法，请检查后重试。" }, { status: 400 });
      if (error instanceof Error && permissionErrors.has(error.message)) return NextResponse.json({ message: error.message }, { status: 403 });
      if (error instanceof Error && safeErrors.has(error.message)) return NextResponse.json({ message: error.message }, { status: 400 });
      return NextResponse.json({ message: "问答操作失败，请稍后再试。" }, { status: 500 });
    },
  }, async ({ request: guardedRequest, sessionUser }) => {
    const payload = questionCommandSchema.parse(await guardedRequest.json());
    const result = await executeQuestionCommand(payload, { userId: sessionUser.id!, role: sessionUser.role,
      roles: sessionUser.roles, scopedCompetitionIds: sessionUser.scopedCompetitionIds });
    // Local compatibility only. The independent Web uses uncached reads and refresh after writes.
    revalidatePath(`/competitions/${payload.competitionId}`);
    revalidatePath(`/competitions/${payload.competitionId}/questions`);
    if ("questionId" in payload) revalidatePath(`/competitions/${payload.competitionId}/questions/${payload.questionId}`);
    return NextResponse.json({ result }, { status: ["ask", "answer", "comment"].includes(payload.operation) ? 201 : 200 });
  });
}
