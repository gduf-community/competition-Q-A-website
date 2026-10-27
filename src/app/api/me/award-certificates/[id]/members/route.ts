import { readOfficialAwardJson } from "@/app/api/official-awards-command";
import { OfficialAwardError } from "@/lib/contracts/official-awards";
import { NextResponse } from "next/server";
import { z } from "zod";

import { isAdminRole } from "@/lib/auth/authorization";
import { isMissingRelationError } from "@/lib/db/errors";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import {
  addAwardMembers,
  listAwardMembersForUser,
} from "@/server/repositories/award-showcase-repository";

const addMembersSchema = z.object({
  memberIds: z.array(z.string().uuid()).min(1).max(20),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

function mapMembersError(error: unknown) {
  if (error instanceof OfficialAwardError) return { status: error.status, message: error.message };
  if (error instanceof z.ZodError) {
    return { status: 400, message: "成员参数不合法。" };
  }

  if (error instanceof SyntaxError) {
    return { status: 400, message: "请求体格式不正确。" };
  }

  if (isMissingRelationError(error)) {
    return {
      status: 503,
      message: "奖状功能尚未就绪，请联系管理员执行数据库迁移。",
    };
  }

  const message = error instanceof Error ? error.message : "操作失败。";
  if (message.includes("成员账号")) {
    return { status: 400, message };
  }
  const status =
    message.includes("不存在") ? 404 : message.includes("无权") ? 403 : 500;
  return { status, message };
}

export async function GET(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:me:award-certificates:list-members",
      auth: true,
      requireCurrentAuthorization: true,
      onError(error) {
        const mapped = mapMembersError(error);
        return NextResponse.json(
          { message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ sessionUser }) => {
      const { id } = await ctx.params;
      // 对象级授权：仅上传者、已核验成员或管理员可读；未授权返回 404 不泄漏存在性。
      const members = await listAwardMembersForUser(
        id,
        sessionUser.id!,
        isAdminRole(sessionUser),
      );
      if (members === null) {
        return NextResponse.json(
          { message: "奖状记录不存在。" },
          { status: 404 },
        );
      }
      return NextResponse.json({ members });
    },
  );
}

export async function POST(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:me:award-certificates:add-members",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:me:award-certificates:add-members",
        limit: 20,
        windowMs: 60_000,
        message: "添加成员过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapMembersError(error);
        return NextResponse.json(
          { message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await ctx.params;
      const body = addMembersSchema.parse(await readOfficialAwardJson(guardedRequest));
      const members = await addAwardMembers(id, body.memberIds, sessionUser.id!);

      await reportEvent({
        userId: sessionUser.id!,
        eventType: "add_award_members",
        targetType: "award_certificate",
        targetId: id,
        sourcePage: `/api/me/award-certificates/${id}/members`,
        metadata: { count: body.memberIds.length },
      });

      return NextResponse.json({ success: true, members });
    },
  );
}
