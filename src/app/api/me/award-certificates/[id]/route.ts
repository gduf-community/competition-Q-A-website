import { NextResponse } from "next/server";

import { isMissingRelationError } from "@/lib/db/errors";
import { withApiGuard } from "@/lib/security/api-guard";
import { deleteMyAward } from "@/server/repositories/award-showcase-repository";
import { reportEvent } from "@/lib/server/observability";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function DELETE(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:me:award-certificates:delete",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:me:award-certificates:delete",
        limit: 10,
        windowMs: 60_000,
        message: "撤销奖状操作过于频繁，请稍后再试。",
      },
      onError(error) {
        if (isMissingRelationError(error)) {
          return NextResponse.json(
            { message: "奖状功能尚未就绪，请联系管理员执行数据库迁移。" },
            { status: 503 },
          );
        }

        const message = error instanceof Error ? error.message : "撤销奖状失败。";
        const status =
          message.includes("不存在") ? 404 : message.includes("无权") ? 403 : 500;
        return NextResponse.json({ message }, { status });
      },
    },
    async ({ sessionUser }) => {
      const { id } = await ctx.params;
      await deleteMyAward(sessionUser.id!, id);
      await reportEvent({ userId: sessionUser.id!, eventType: "delete_award_certificate", targetType: "award_certificate",
        targetId: id, sourcePage: `/me/achievements/${id}`, metadata: { action: "owner_delete" } });
      return NextResponse.json({ success: true });
    },
  );
}
