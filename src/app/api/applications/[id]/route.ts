import { NextResponse } from "next/server";
import { z } from "zod";

import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { getApplicationForEdit } from "@/server/repositories/application-repository";
import { updateApplicationService } from "@/server/services/application-service";
import { assertRegistrationTransition } from "@/server/services/application-status-service";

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

const advisorSchema = z.object({
  name: z.string().min(2, "请输入指导老师姓名"),
  college: z.string().min(2, "请输入指导老师所在学院"),
  major: z.string().min(2, "请输入指导老师专业"),
  phone: z.string().min(6, "请输入有效手机号"),
  email: z.string().email("请输入有效邮箱地址"),
});

const updateSchema = z
  .object({
    competitionId: z.string().min(1),
    applicantName: z.string().min(2),
    studentId: z.string().min(6),
    college: z.string().min(2),
    major: z.string().min(2),
    grade: z.string().min(1),
    phone: z.string().min(6),
    email: z.string().email(),
    selectedSubTrack: z.string().max(120).optional(),
    statement: z.string().optional(),
    teamName: z.string().optional(),
    teamMembers: z.array(teamMemberSchema).max(MAX_TEAM_MEMBERS_PER_REQUEST).optional(),
    advisor: advisorSchema.optional(),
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

const SAFE_UPDATE_ERROR_MESSAGES = new Set([
  "比赛不存在。",
  "报名记录不存在。",
  "无权修改该报名记录。",
  "当前状态不允许修改报名信息。",
  "所选子赛道不存在。",
  "登录会话已失效，请重新登录后重试。",
  "报名邮箱必须与当前登录账号一致。",
  "该比赛的该子赛道已存在一条活跃报名记录。",
  "该比赛未选择子赛道的报名已存在一条活跃记录。",
]);

function mapUpdateError(error: unknown) {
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
      rateLimit: {
        namespace: "api:applications:update",
        limit: 6,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapUpdateError(error);
        return NextResponse.json({ message: mapped.message }, { status: mapped.status });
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

      assertRegistrationTransition(editData.status, "submitted");

      const body = updateSchema.parse(await guardedRequest.json());
      const application = await updateApplicationService(id, {
        ...body,
        applicantUserId: sessionUser.id!,
      });

      await reportEvent({
        userId: sessionUser.id!,
        eventType: "update_registration",
        targetType: "competition",
        targetId: body.competitionId,
        sourcePage: `/api/applications/${id}`,
        metadata: {
          mode: body.mode,
        },
      });

      return NextResponse.json({ application }, { status: 200 });
    },
  );
}
