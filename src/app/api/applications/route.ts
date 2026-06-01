import { NextResponse } from "next/server";
import { z } from "zod";

import { getSessionUser } from "@/lib/auth/session";
import { reportApiError, reportEvent } from "@/lib/server/observability";
import {
  enforceRateLimit,
  RateLimitExceededError,
  resolveRateLimitClientKey,
} from "@/lib/security/rate-limit";
import { submitApplicationService } from "@/server/services/application-service";

const MAX_TEAM_MEMBERS_PER_REQUEST = 30;

const teamMemberSchema = z.object({
  name: z.string().min(2),
  studentId: z.string().min(6),
  college: z.string().min(2),
  major: z.string().min(2),
  grade: z.string().min(1),
  phone: z.string().min(6),
  email: z.string().email(),
});

const submitSchema = z
  .object({
    competitionId: z.string().min(1),
    applicantName: z.string().min(2),
    studentId: z.string().min(6),
    college: z.string().min(2),
    major: z.string().min(2),
    grade: z.string().min(1),
    phone: z.string().min(6),
    email: z.string().email(),
    statement: z.string().min(12),
    teamName: z.string().optional(),
    teamMembers: z.array(teamMemberSchema).max(MAX_TEAM_MEMBERS_PER_REQUEST).optional(),
    mode: z.enum(["individual", "team"]),
  })
  .superRefine((value, ctx) => {
    if (value.mode === "team") {
      if (!value.teamName?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["teamName"],
          message: "团队报名必须填写团队名称。",
        });
      }

      if ((value.teamMembers?.length ?? 0) < 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["teamMembers"],
          message: "团队报名至少填写 1 名队员信息。",
        });
      }
      return;
    }

    if ((value.teamMembers?.length ?? 0) > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["teamMembers"],
        message: "个人报名不应包含队员信息。",
      });
    }
  });

const SAFE_APPLICATION_ERROR_MESSAGES = new Set([
  "比赛不存在。",
  "当前比赛不在报名阶段。",
  "报名模式与比赛配置不一致。",
  "团队报名至少需要 2 人（含队长）。",
  "该比赛已存在一条活跃报名记录。",
  "登录会话已失效，请重新登录后重试。",
  "报名邮箱必须与当前登录账号一致。",
]);

function mapApplicationError(error: unknown) {
  if (error instanceof z.ZodError) {
    return { status: 400, message: "报名参数不合法，请检查后重试。" };
  }

  if (error instanceof SyntaxError) {
    return { status: 400, message: "请求体格式不正确。" };
  }

  if (error instanceof Error) {
    if (SAFE_APPLICATION_ERROR_MESSAGES.has(error.message)) {
      return { status: 400, message: error.message };
    }

    if (error.message.startsWith("队伍总人数不能超过 ")) {
      return { status: 400, message: error.message };
    }

    if (error.message.includes("写操作已禁用")) {
      return { status: 503, message: "报名服务暂不可用，请稍后再试。" };
    }
  }

  return { status: 500, message: "报名提交失败，请稍后再试。" };
}

export async function POST(request: Request) {
  let sessionUserId: string | null = null;
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json(
        { message: "请先登录后再提交报名。" },
        { status: 401 },
      );
    }
    sessionUserId = sessionUser.id;
    const rateLimitKey = resolveRateLimitClientKey(request, sessionUser.id);
    enforceRateLimit({
      namespace: "api:applications:submit",
      key: rateLimitKey,
      limit: 6,
      windowMs: 60_000,
      message: "报名提交过于频繁，请稍后再试。",
    });

    const body = submitSchema.parse(await request.json());
    const application = await submitApplicationService({
      ...body,
      applicantUserId: sessionUser.id,
    });

    await reportEvent({
      userId: sessionUser.id,
      eventType: "submit_registration",
      targetType: "competition",
      targetId: body.competitionId,
      sourcePage: "/api/applications",
      metadata: {
        mode: body.mode,
      },
    });

    return NextResponse.json({ application }, { status: 201 });
  } catch (error) {
    if (error instanceof RateLimitExceededError) {
      await reportApiError(error, {
        scope: "api:applications:submit",
        request,
        userId: sessionUserId,
        statusCode: 429,
      });
      return NextResponse.json(
        { message: error.message },
        {
          status: 429,
          headers: { "Retry-After": String(error.retryAfterSeconds) },
        },
      );
    }
    const mapped = mapApplicationError(error);
    await reportApiError(error, {
      scope: "api:applications:submit",
      request,
      userId: sessionUserId,
      statusCode: mapped.status,
    });
    return NextResponse.json({ message: mapped.message }, { status: mapped.status });
  }
}
