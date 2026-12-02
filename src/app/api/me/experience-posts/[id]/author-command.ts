import { NextResponse } from "next/server";

import { isMissingRelationError } from "@/lib/db/errors";
import { withApiGuard } from "@/lib/security/api-guard";
import {
  deleteExperiencePost, offlineExperiencePost, submitExperiencePost, withdrawExperiencePost,
} from "@/server/repositories/experience-post-repository";

const commands = {
  submit: {
    run: submitExperiencePost, rateLimitLabel: "提交流程", failure: "提交失败。",
    notFound: "文章不存在", invalidState: "草稿",
  },
  withdraw: {
    run: withdrawExperiencePost, rateLimitLabel: "撤回", failure: "撤回失败。",
    notFound: "不存在", invalidState: null,
  },
  offline: {
    run: offlineExperiencePost, rateLimitLabel: "状态切换", failure: "下线失败。",
    notFound: "不存在", invalidState: "已发布",
  },
  delete: {
    run: deleteExperiencePost, rateLimitLabel: "删除", failure: "删除失败。",
    notFound: "文章不存在", invalidState: null,
  },
};

export type PostContext = { params: Promise<{ id: string }> };

export function runAuthorCommand(request: Request, ctx: PostContext, action: keyof typeof commands) {
  const command = commands[action];
  const scope = `api:me:experience-posts:${action}`;
  return withApiGuard(request, {
    scope,
    auth: true,
    rateLimit: {
      namespace: scope, limit: 10, windowMs: 60_000,
      message: `经验文章${command.rateLimitLabel}过于频繁，请稍后再试。`,
    },
    onError(error) {
      if (isMissingRelationError(error)) {
        return NextResponse.json({ message: "经验文章功能尚未就绪，请联系管理员执行数据库迁移。" }, { status: 503 });
      }
      const message = error instanceof Error ? error.message : command.failure;
      let status = 500;
      if (message.includes(command.notFound)) status = 404;
      else if (command.invalidState && message.includes(command.invalidState)) status = 400;
      return NextResponse.json({ message }, { status });
    },
  }, async ({ sessionUser }) => {
    const { id } = await ctx.params;
    await command.run(sessionUser.id!, id);
    return NextResponse.json({ success: true });
  });
}
