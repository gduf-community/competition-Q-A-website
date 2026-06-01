import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { z } from "zod";

import { auth } from "@/lib/auth/auth";
import {
  enforceRateLimit,
  RateLimitExceededError,
  resolveRateLimitClientKey,
} from "@/lib/security/rate-limit";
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

function logQuestionApiError(error: unknown) {
  if (error instanceof z.ZodError) {
    console.error("[questions:ask] failed: invalid-request");
    return;
  }

  if (error instanceof SyntaxError) {
    console.error("[questions:ask] failed: invalid-json");
    return;
  }

  if (error instanceof Error) {
    if (process.env.NODE_ENV === "production") {
      console.error(`[questions:ask] failed: ${error.name}`);
      return;
    }
    console.error(`[questions:ask] failed: ${error.name} ${error.message}`);
    return;
  }

  console.error("[questions:ask] failed: unknown-error");
}

export async function POST(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json(
        { message: "请先登录后再提问。" },
        { status: 401 },
      );
    }
    const rateLimitKey = resolveRateLimitClientKey(request, session.user.id);
    enforceRateLimit({
      namespace: "api:questions:ask",
      key: rateLimitKey,
      limit: 10,
      windowMs: 60_000,
      message: "提问过于频繁，请稍后再试。",
    });

    const body = askQuestionSchema.parse(await request.json());
    const question = await askQuestionService({
      ...body,
      actor: {
        userId: session.user.id,
        role: session.user.role,
        scopedCompetitionIds: session.user.scopedCompetitionIds ?? [],
      },
    });

    revalidatePath(`/competitions/${body.competitionId}/questions`);
    revalidatePath(`/competitions/${body.competitionId}`);

    return NextResponse.json({ question }, { status: 201 });
  } catch (error) {
    if (error instanceof RateLimitExceededError) {
      return NextResponse.json(
        { message: error.message },
        {
          status: 429,
          headers: { "Retry-After": String(error.retryAfterSeconds) },
        },
      );
    }
    const mapped = mapQuestionError(error);
    logQuestionApiError(error);
    return NextResponse.json({ message: mapped.message }, { status: mapped.status });
  }
}
