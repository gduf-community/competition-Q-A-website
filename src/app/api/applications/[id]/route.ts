import { NextResponse } from "next/server";
import { z } from "zod";
import { applicationRequestSchema, applicationFieldsSchema, verifiedTeamApplicationFieldsSchema, VerifiedTeamRegistrationError } from "@/lib/contracts/applications";
import { TeamError } from "@/lib/team-policy";
import { RegistrationInputError } from "@/lib/registration-policy";

import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { readApplicationJson } from "@/lib/security/application-json";
import { getApplicationForEdit } from "@/server/repositories/application-repository";
import { updateApplicationService } from "@/server/services/application-service";
import { assertRegistrationTransition } from "@/server/services/application-status-service";

const SAFE_UPDATE_ERROR_MESSAGES = new Set([
  "比赛不存在。",
  "报名记录不存在。",
  "无权修改该报名记录。",
  "当前状态不允许修改报名信息。",
  "所选子赛道不存在。",
  "请选择子赛道。",
  "登录会话已失效，请重新登录后重试。",
  "报名邮箱必须与当前登录账号一致。",
  "报名学号必须与当前登录账号一致。",
  "该比赛的该子赛道已存在一条活跃报名记录。",
  "该比赛未选择子赛道的报名已存在一条活跃记录。",
  "团队报名必须填写团队名称。",
  "团队报名至少填写 1 名队员信息。",
  "个人报名不能包含团队信息。",
  "不得修改报名所属比赛。",
  "不得修改原报名模式。",
  "报名尚未开始。",
  "报名已截止。",
  "原报名模式与比赛当前配置不一致，请联系管理员处理。",
]);

function mapUpdateError(error: unknown) {
  if (error instanceof VerifiedTeamRegistrationError || error instanceof TeamError)
    return { status: error.status, message: error.message, code: error.code };
  if (error instanceof RegistrationInputError) {
    return { status: 400, message: error.message };
  }

  if (error instanceof z.ZodError) {
    return {
      status: 400,
      message: "报名参数不合法，请检查后重试。",
    };
  }

  if (error instanceof SyntaxError) {
    return {
      status: 400,
      message: "请求体格式不正确。",
    };
  }

  if (error instanceof Error) {
    if (SAFE_UPDATE_ERROR_MESSAGES.has(error.message)) {
      return { status: 400, message: error.message };
    }

    if (error.message.startsWith("队伍总人数不能超过")) {
      return { status: 400, message: error.message };
    }

    if (error.message.startsWith("非法状态流转")) {
      return { status: 400, message: error.message };
    }

    if (error.message.includes("写操作已禁用")) {
      return {
        status: 503,
        message: "报名服务暂不可用，请稍后再试。",
      };
    }
  }

  return {
    status: 500,
    message: "修改报名失败，请稍后再试。",
  };
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withApiGuard(
    request,
    {
      scope: "api:applications:update",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:applications:update",
        limit: 6,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapUpdateError(error);
        return NextResponse.json({ message: mapped.message, code: "code" in mapped ? mapped.code : undefined }, { status: mapped.status });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await params;
      const editData = await getApplicationForEdit(id, sessionUser.id!);

      if (!editData) {
        return NextResponse.json(
          { message: "报名记录不存在。" },
          { status: 404 },
        );
      }

      if (editData.membershipSource !== "verified_team") assertRegistrationTransition(editData.status, "submitted");

      const input = await readApplicationJson(guardedRequest);
      if (input instanceof Response) return input;
      const isVerified = editData.membershipSource === "verified_team" || (input !== null && typeof input === "object" && "teamId" in input);
      const body = isVerified ? verifiedTeamApplicationFieldsSchema.parse(input) : applicationFieldsSchema.parse(input);
      if (!isVerified && editData.mode === "team" && !("teamName" in body && body.teamName?.trim())) {
        return NextResponse.json(
          { message: "团队报名必须填写团队名称。" },
          { status: 400 },
        );
      }
      if (!isVerified && editData.mode === "team" && (!("teamMembers" in body) || (body.teamMembers?.length ?? 0) < 1)) {
        return NextResponse.json(
          { message: "团队报名至少填写 1 名队员信息。" },
          { status: 400 },
        );
      }
      if (editData.mode === "individual" && "teamMembers" in body && (body.teamMembers?.length ?? 0) > 0) {
        return NextResponse.json(
          { message: "个人报名不应包含队员信息。" },
          { status: 400 },
        );
      }
      const application = await updateApplicationService(id, applicationRequestSchema.parse({
        ...body,
        competitionId: editData.competitionId,
        mode: editData.mode,
      }), sessionUser, guardedRequest.headers.get("Idempotency-Key") ?? undefined);

      await reportEvent({
        userId: sessionUser.id!,
        eventType: "update_registration",
        targetType: "competition",
        targetId: editData.competitionId,
        sourcePage: `/api/applications/${id}`,
        metadata: {
          mode: editData.mode,
        },
      });

      return NextResponse.json({ application }, { status: 200 });
    },
  );
}
