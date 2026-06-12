import { NextResponse } from "next/server";
import { z } from "zod";

import { isSuperAdminRole } from "@/lib/auth/authorization";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { isMissingRelationError } from "@/lib/db/errors";
import { sanitizeOptionalText } from "@/lib/security/text-sanitize";
import {
  adminOfflinePost,
  reviewPost,
} from "@/server/repositories/experience-post-repository";

const reviewSchema = z.object({
  action: z.enum(["approve", "reject", "offline"]),
  comment: z.string().max(500).optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

function mapReviewError(error: unknown) {
  if (error instanceof z.ZodError) {
    const message = error.issues.map((issue) => issue.message).join("；");
    return { status: 400, message };
  }

  if (error instanceof SyntaxError) {
    return { status: 400, message: "请求体格式不正确。" };
  }

  if (isMissingRelationError(error)) {
    return {
      status: 503,
      message: "经验文章功能尚未初始化，请先执行数据库迁移。",
    };
  }

  if (error instanceof Error) {
    if (error.message === "文章不存在。") {
      return { status: 404, message: error.message };
    }

    if (
      error.message === "仅待审核的文章可审核。" ||
      error.message === "仅已发布的文章可强制下线。"
    ) {
      return { status: 400, message: error.message };
    }
  }

  return { status: 500, message: "审核失败。" };
}

export async function POST(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:experience-posts:review",
      auth: true,
      permission(sessionUser) {
        if (!isSuperAdminRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      rateLimit: {
        namespace: "api:admin:experience-posts:review",
        limit: 10,
        windowMs: 60_000,
        message: "审核操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapReviewError(error);
        return NextResponse.json(
          { message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await ctx.params;
      const body = reviewSchema.parse(await guardedRequest.json());
      const sanitizedComment =
        sanitizeOptionalText(body.comment, { emptyToNull: true }) ?? undefined;

      if (body.action === "offline") {
        await adminOfflinePost(id, sessionUser.id!, sanitizedComment);
      } else {
        await reviewPost(id, body.action, sessionUser.id!, sanitizedComment);
      }

      await reportEvent({
        userId: sessionUser.id!,
        eventType: "review_experience_post",
        targetType: "experience_post",
        targetId: id,
        sourcePage: `/api/admin/experience-posts/${id}/review`,
        metadata: {
          action: body.action,
        },
      });

      return NextResponse.json({ success: true });
    },
  );
}
