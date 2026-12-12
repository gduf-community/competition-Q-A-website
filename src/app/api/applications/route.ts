import { NextResponse } from "next/server";
import { z } from "zod";
import { applicationRequestSchema, VerifiedTeamRegistrationError } from "@/lib/contracts/applications";
import { TeamError } from "@/lib/team-policy";
import { RegistrationInputError } from "@/lib/registration-policy";

import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { readApplicationJson } from "@/lib/security/application-json";
import { submitApplicationService } from "@/server/services/application-service";

const SAFE_APPLICATION_ERROR_MESSAGES = new Set([
  "比赛不存在。",
  "当前比赛不在报名阶段。",
  "报名模式与比赛配置不一致。",
  "所选子赛道不存在。",
  "请选择子赛道。",
  "该比赛已存在一条活跃报名记录。",
  "登录会话已失效，请重新登录后重试。",
  "报名邮箱必须与当前登录账号一致。",
  "报名学号必须与当前登录账号一致。",
  "该比赛的该子赛道已存在一条活跃报名记录。",
  "该比赛未选择子赛道的报名已存在一条活跃记录。",
  "团队报名必须填写团队名称。",
  "团队报名至少填写 1 名队员信息。",
  "个人报名不能包含团队信息。",
  "本比赛要求必须填写至少一位指导老师信息。",
  "报名尚未开始。",
  "报名已截止。",
]);

function mapApplicationError(error: unknown) {
  if (error instanceof VerifiedTeamRegistrationError || error instanceof TeamError)
    return { status: error.status, message: error.message, code: error.code };
  if (error instanceof RegistrationInputError) {
    return { status: 400, message: error.message };
  }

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

    if (error.message.startsWith("队伍总人数不能超过")) {
      return { status: 400, message: error.message };
    }

    if (error.message.includes("写操作已禁用")) {
      return { status: 503, message: "报名服务暂不可用，请稍后再试。" };
    }
  }

  return { status: 500, message: "报名提交失败，请稍后再试。" };
}

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:applications:submit",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "applications:submit",
        limit: 6,
        windowMs: 60_000,
        message: "报名提交过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapApplicationError(error);
        return NextResponse.json({ message: mapped.message, code: "code" in mapped ? mapped.code : undefined }, { status: mapped.status });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const input = await readApplicationJson(guardedRequest);
      if (input instanceof Response) return input;
      const body = applicationRequestSchema.parse(input);
      const application = await submitApplicationService({
        ...body,
      }, sessionUser, guardedRequest.headers.get("Idempotency-Key") ?? undefined);

      await reportEvent({
        userId: sessionUser.id!,
        eventType: "submit_registration",
        targetType: "competition",
        targetId: body.competitionId,
        sourcePage: "/api/applications",
        metadata: {
          mode: body.mode,
        },
      });

      return NextResponse.json({ application }, { status: 201 });
    },
  );
}
