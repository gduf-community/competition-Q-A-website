import { NextResponse } from "next/server";
import { z } from "zod";
import { eq, or } from "drizzle-orm";

import { isSuperAdminRole } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { isMissingRelationError } from "@/lib/db/errors";
import { users } from "@/lib/db/schema";
import { hashEmailLookup } from "@/lib/security/personal-data";
import { assertSameOrigin } from "@/lib/security/origin-guard";

import {
  sanitizeOptionalText,
  sanitizePlainText,
} from "@/lib/security/text-sanitize";
import { createExperiencePost } from "@/server/repositories/experience-post-repository";

const inviteSchema = z.object({
  email: z.string().email("请输入有效邮箱地址。"),
  competitionTitle: z.string().max(300).optional(),
  awardLevel: z.string().max(120).optional(),
  title: z
    .string()
    .min(1, "标题不能为空")
    .max(300)
    .optional()
    .default("经验文章"),
});

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!sessionUser.id || !isSuperAdminRole(sessionUser)) {
      return NextResponse.json({ message: "无权访问。" }, { status: 403 });
    }

    const body = inviteSchema.parse(await request.json());

    const db = getDb();
    const userRow = await db.query.users.findFirst({
      where: or(
        eq(users.emailHash, hashEmailLookup(body.email)),
        eq(users.email, body.email),
      ),
    });

    if (!userRow) {
      return NextResponse.json(
        { message: "未找到对应用户，请确认该邮箱已完成注册。" },
        { status: 404 },
      );
    }

    const post = await createExperiencePost(userRow.id, {
      competitionTitle: sanitizeOptionalText(body.competitionTitle, {
        allowNewline: false,
        emptyToNull: true,
      }),
      title: sanitizePlainText(body.title, { allowNewline: false }),
      awardLevel: sanitizeOptionalText(body.awardLevel, {
        allowNewline: false,
        emptyToNull: true,
      }),
    });

    return NextResponse.json({ data: post }, { status: 201 });
  } catch (error) {
    if (error instanceof z.ZodError) {
      const message = error.issues.map((issue) => issue.message).join("；");
      return NextResponse.json({ message }, { status: 400 });
    }
    if (isMissingRelationError(error)) {
      return NextResponse.json(
        { message: "经验文章功能尚未初始化，请先执行数据库迁移。" },
        { status: 503 },
      );
    }
    console.error("[admin/experience-posts/invite:POST]", error);
    return NextResponse.json({ message: "邀请创建失败。" }, { status: 500 });
  }
}
