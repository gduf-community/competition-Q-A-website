import { NextResponse } from "next/server";
import { z } from "zod";

import { getSessionUser } from "@/lib/auth/session";
import { isMissingRelationError } from "@/lib/db/errors";
import { createCsrfErrorResponse } from "@/lib/security/api-guard";
import { sanitizeRichTextHtml } from "@/lib/security/html-sanitize";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { sanitizeOptionalText, sanitizePlainText } from "@/lib/security/text-sanitize";
import {
  deleteExperiencePost,
  getMyExperiencePost,
  updateExperiencePost,
} from "@/server/repositories/experience-post-repository";
import { assertShowcaseInvitationForUser } from "@/server/repositories/hall-of-fame-repository";

const updateSchema = z.object({
  competitionId: z.string().max(64).nullable().optional(),
  competitionTitle: z.string().max(300).nullable().optional(),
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
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "请先登录。" }, { status: 401 });
    }

    await assertShowcaseInvitationForUser(sessionUser.id);

    const { id } = await ctx.params;
    const body = updateSchema.parse(await request.json());
    const post = await updateExperiencePost(sessionUser.id, id, {
      competitionId: sanitizeOptionalText(body.competitionId, {
        allowNewline: false,
        emptyToNull: true,
      }),
      competitionTitle: sanitizeOptionalText(body.competitionTitle, {
        allowNewline: false,
        emptyToNull: true,
      }),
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
  } catch (error) {
    const csrfResponse = createCsrfErrorResponse(error);
    if (csrfResponse) {
      return csrfResponse;
    }
    if (error instanceof z.ZodError) {
      const message = error.issues.map((issue) => issue.message).join("；");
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
      : message.includes("仅受超级管理员邀请")
        ? 403
        : message.includes("可编辑")
          ? 400
          : 500;
    console.error("[me/experience-posts/[id]:PUT]", error);
    return NextResponse.json({ message }, { status });
  }
}

export async function DELETE(request: Request, ctx: RouteContext) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "请先登录。" }, { status: 401 });
    }
    const { id } = await ctx.params;
    await deleteExperiencePost(sessionUser.id, id);
    return NextResponse.json({ success: true });
  } catch (error) {
    const csrfResponse = createCsrfErrorResponse(error);
    if (csrfResponse) {
      return csrfResponse;
    }
    if (isMissingRelationError(error)) {
      return NextResponse.json(
        { message: "经验文章功能尚未就绪，请联系管理员执行数据库迁移。" },
        { status: 503 },
      );
    }
    const message = error instanceof Error ? error.message : "删除失败。";
    const status =
      message.includes("文章不存在") ? 404 : message.includes("下线") ? 400 : 500;
    console.error("[me/experience-posts/[id]:DELETE]", error);
    return NextResponse.json({ message }, { status });
  }
}
