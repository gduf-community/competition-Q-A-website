import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { z } from "zod";

import { withApiGuard } from "@/lib/security/api-guard";
import { askQuestionService } from "@/server/services/question-service";

const SAFE_QUESTION_ERROR_MESSAGES = new Set([
  "请先登录后再提问。",
  "比赛不存在或暂不可提问。",
]);

const askQuestionSchema = z.object({
  competitionId: z.string().min(1),
  title: z.string().min(4, "标题至少 4 个字符").max(255),
  body: z.string().min(10, "正文至少 10 个字符"),
});

function mapQuestionError(error: unknown) {
  if (error instanceof z.ZodError) {
    return { status: 400, message: "提问参数不合法，请检查后重试。" };
  }

  if (error instanceof SyntaxError) {
    return { status: 400, message: "请求体格式不正确。" };
  }

  if (error instanceof Error) {
    if (SAFE_QUESTION_ERROR_MESSAGES.has(error.message)) {
      return { status: 400, message: error.message };
    }
  }

  return { status: 500, message: "发布问题失败，请稍后再试。" };
}

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:questions:ask",
      auth: true,
      rateLimit: {
        namespace: "api:questions:ask",
        limit: 10,
        windowMs: 60_000,
        message: "提问过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapQuestionError(error);
        return NextResponse.json({ message: mapped.message }, { status: mapped.status });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const body = askQuestionSchema.parse(await guardedRequest.json());
      const question = await askQuestionService({
        ...body,
        actor: {
          userId: sessionUser.id!,
          role: sessionUser.role,
          scopedCompetitionIds: sessionUser.scopedCompetitionIds ?? [],
        },
      });

      revalidatePath(`/competitions/${body.competitionId}/questions`);
      revalidatePath(`/competitions/${body.competitionId}`);

      return NextResponse.json({ question }, { status: 201 });
    },
  );
}
