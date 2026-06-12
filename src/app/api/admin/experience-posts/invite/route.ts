import { eq, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { isSuperAdminRole } from "@/lib/auth/authorization";
import { getDb } from "@/lib/db/client";
import { isMissingRelationError } from "@/lib/db/errors";
import { users } from "@/lib/db/schema";
import { withApiGuard } from "@/lib/security/api-guard";
import { hashEmailLookup } from "@/lib/security/personal-data";
import {
  sanitizeOptionalText,
  sanitizePlainText,
} from "@/lib/security/text-sanitize";
import { getCompetitionById } from "@/server/repositories/competition-repository";
import { createExperiencePost } from "@/server/repositories/experience-post-repository";

const inviteSchema = z.object({
  email: z.string().email("请输入有效邮箱地址。"),
  competitionId: z.string().uuid("请选择有效的比赛。"),
  awardLevel: z.string().max(120).optional(),
  title: z
    .string()
    .min(1, "标题不能为空")
    .max(300)
    .optional()
    .default("经验文章"),
});

function mapInviteError(error: unknown) {
  if (error instanceof z.ZodError) {
    const message = error.issues.map((issue) => issue.message).join("，");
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

  return { status: 500, message: "邀请创建失败。" };
}

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:experience-posts:invite",
      auth: true,
      permission(sessionUser) {
        if (!isSuperAdminRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      rateLimit: {
        namespace: "api:admin:experience-posts:invite",
        limit: 10,
        windowMs: 60_000,
        message: "邀请操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapInviteError(error);
        return NextResponse.json(
          { message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ request: guardedRequest }) => {
      const body = inviteSchema.parse(await guardedRequest.json());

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

      const competition = await getCompetitionById(body.competitionId);
      if (!competition) {
        return NextResponse.json(
          { message: "关联比赛不存在。" },
          { status: 404 },
        );
      }

      const post = await createExperiencePost(userRow.id, {
        competitionId: competition.id,
        competitionTitle: competition.title,
        title: sanitizePlainText(body.title, { allowNewline: false }),
        awardLevel: sanitizeOptionalText(body.awardLevel, {
          allowNewline: false,
          emptyToNull: true,
        }),
      });

      return NextResponse.json({ data: post }, { status: 201 });
    },
  );
}
