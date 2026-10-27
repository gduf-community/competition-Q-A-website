import { NextResponse } from "next/server";

import { isMissingRelationError } from "@/lib/db/errors";
import { withApiGuard } from "@/lib/security/api-guard";
import { removeAwardMember } from "@/server/repositories/award-showcase-repository";

interface RouteContext {
  params: Promise<{ id: string; memberId: string }>;
}

function mapRemoveError(error: unknown) {
  if (isMissingRelationError(error)) {
    return {
      status: 503,
      message: "奖状功能尚未就绪，请联系管理员执行数据库迁移。",
    };
  }

  const message = error instanceof Error ? error.message : "移除成员失败。";
  const status = message.includes("不存在")
    ? 404
    : message.includes("无权")
      ? 403
      : message.includes("不可移除")
        ? 400
        : 500;
  return { status, message };
}

export async function DELETE(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:me:award-certificates:remove-member",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:me:award-certificates:remove-member",
        limit: 30,
        windowMs: 60_000,
        message: "移除成员过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapRemoveError(error);
        return NextResponse.json(
          { message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ sessionUser }) => {
      const { id, memberId } = await ctx.params;
      const members = await removeAwardMember(id, memberId, sessionUser.id!);
      return NextResponse.json({ success: true, members });
    },
  );
}
