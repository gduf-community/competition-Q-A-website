import { NextResponse } from "next/server";
import { z } from "zod";

import { getSessionUser } from "@/lib/auth/session";
import { isMissingRelationError } from "@/lib/db/errors";
import { createCsrfErrorResponse } from "@/lib/security/api-guard";
import { sanitizeRichTextHtml } from "@/lib/security/html-sanitize";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { sanitizeOptionalText, sanitizePlainText } from "@/lib/security/text-sanitize";
import {
  listMyExperiencePosts,
  createExperiencePost,
} from "@/server/repositories/experience-post-repository";

const createSchema = z.object({
  competitionId: z.string().max(64).nullable().optional(),
  competitionTitle: z.string().max(300).nullable().optional(),
  title: z.string().min(1, "标题不能为空").max(300),
  content: z.string().optional(),
  awardLevel: z.string().max(120).nullable().optional(),
  coverImage: z.string().nullable().optional(),
});

export async function GET() {
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "请先登录。" }, { status: 401 });
    }
    const posts = await listMyExperiencePosts(sessionUser.id);
    return NextResponse.json({ data: posts });
  } catch (error) {
    if (isMissingRelationError(error)) {
      return NextResponse.json({ data: [] });
    }
    console.error("[me/experience-posts:GET]", error);
    return NextResponse.json({ message: "获取文章列表失败。" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "请先登录。" }, { status: 401 });
    }
    const body = createSchema.parse(await request.json());
    const post = await createExperiencePost(sessionUser.id, {
      competitionId: sanitizeOptionalText(body.competitionId, {
        allowNewline: false,
        emptyToNull: true,
      }),
      competitionTitle: sanitizeOptionalText(body.competitionTitle, {
        allowNewline: false,
        emptyToNull: true,
      }),
      title: sanitizePlainText(body.title, { allowNewline: false }),
      content: sanitizeRichTextHtml(body.content ?? ""),
      awardLevel: sanitizeOptionalText(body.awardLevel, {
        allowNewline: false,
        emptyToNull: true,
      }),
      coverImage: sanitizeOptionalText(body.coverImage, {
        allowNewline: false,
        emptyToNull: true,
      }),
    });
    return NextResponse.json({ data: post }, { status: 201 });
  } catch (error) {
    const csrfResponse = createCsrfErrorResponse(error);
    if (csrfResponse) {
      return csrfResponse;
    }
    if (error instanceof z.ZodError) {
      const message = error.issues.map((e) => e.message).join("；");
      return NextResponse.json({ message }, { status: 400 });
    }
    if (isMissingRelationError(error)) {
      return NextResponse.json(
        { message: "经验文章功能尚未就绪，请联系管理员执行数据库迁移。" },
        { status: 503 },
      );
    }
    console.error("[me/experience-posts:POST]", error);
    return NextResponse.json({ message: "创建文章失败。" }, { status: 500 });
  }
}
