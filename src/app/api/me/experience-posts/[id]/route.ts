import { updateExperiencePost, ExperienceConflictError } from "@/server/services/experience-post-service";
import { NextResponse } from "next/server";
import { z } from "zod";

import { getSessionUser } from "@/lib/auth/session";
import { isMissingRelationError } from "@/lib/db/errors";
import { withApiGuard } from "@/lib/security/api-guard";
import { sanitizeRichTextHtml } from "@/lib/security/html-sanitize";
import {
  sanitizeOptionalText,
  sanitizePlainText,
} from "@/lib/security/text-sanitize";
import {
  deleteExperiencePost,
  getMyExperiencePost,
} from "@/server/repositories/experience-post-repository";

const updateSchema = z.object({
  title: z.string().min(1).max(300).optional(),
  content: z.string().optional(),
  awardLevel: z.string().max(120).nullable().optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(_request: Request, ctx: RouteContext) {
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "请先登录。" }, { status: 401 });
    }
    const { id } = await ctx.params;
    const post = await getMyExperiencePost(sessionUser.id, id);
    if (!post) {
      return NextResponse.json({ message: "文章不存在。" }, { status: 404 });
    }
    return NextResponse.json({ data: post });
  } catch (error) {
    if (isMissingRelationError(error)) {
      return NextResponse.json(
        { message: "经验文章功能尚未就绪，请联系管理员执行数据库迁移。" },
        { status: 503 },
      );
    }
    console.error("[me/experience-posts/[id]:GET]", error);
    return NextResponse.json({ message: "获取文章失败。" }, { status: 500 });
  }
}

export async function PUT(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:me:experience-posts:update",
      auth: true,
      rateLimit: {
        namespace: "api:me:experience-posts:update",
        limit: 20,
        windowMs: 60_000,
        message: "经验文章更新过于频繁，请稍后再试。",
      },
      onError(error) {
        if (error instanceof ExperienceConflictError) return NextResponse.json({ message: error.message }, { status: 409 });
        if (error instanceof z.ZodError) {
          const message = error.issues.map((issue) => issue.message).join("，");
          return NextResponse.json({ message }, { status: 400 });
        }
        if (isMissingRelationError(error)) {
          return NextResponse.json(
            { message: "经验文章功能尚未就绪，请联系管理员执行数据库迁移。" },
            { status: 503 },
          );
        }
        const message = error instanceof Error ? error.message : "更新失败。";
        const status = message.includes("文章不存在")
          ? 404
          : message.includes("可编辑")
            ? 400
            : 500;
        return NextResponse.json({ message }, { status });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await ctx.params;
      const body = updateSchema.parse(await guardedRequest.json());
      const post = await updateExperiencePost(sessionUser.id!, id, {
        title:
          body.title === undefined
            ? undefined
            : sanitizePlainText(body.title, { allowNewline: false }),
        content:
          body.content === undefined
            ? undefined
            : sanitizeRichTextHtml(body.content),
        awardLevel: sanitizeOptionalText(body.awardLevel, {
          allowNewline: false,
          emptyToNull: true,
        }),
      });
      return NextResponse.json({ data: post });
    },
  );
}

export async function DELETE(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:me:experience-posts:delete",
      auth: true,
      rateLimit: {
        namespace: "api:me:experience-posts:delete",
        limit: 10,
        windowMs: 60_000,
        message: "经验文章删除过于频繁，请稍后再试。",
      },
      onError(error) {
        if (isMissingRelationError(error)) {
          return NextResponse.json(
            { message: "经验文章功能尚未就绪，请联系管理员执行数据库迁移。" },
            { status: 503 },
          );
        }
        const message = error instanceof Error ? error.message : "删除失败。";
        const status = message.includes("文章不存在") ? 404 : 500;
        return NextResponse.json({ message }, { status });
      },
    },
    async ({ sessionUser }) => {
      const { id } = await ctx.params;
      await deleteExperiencePost(sessionUser.id!, id);
      return NextResponse.json({ success: true });
    },
  );
}
