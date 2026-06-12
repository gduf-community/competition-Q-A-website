import { eq, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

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
import {
  createHallOfFameEntry,
  listAllAdmin,
} from "@/server/repositories/hall-of-fame-repository";

const createSchema = z.object({
  email: z.string().email("请输入有效邮箱地址。"),
  tag: z.string().max(120).optional().default(""),
  bio: z.string().max(2000).optional(),
  adminBio: z.string().max(2000).nullable().optional(),
  status: z.enum(["invited", "candidate", "active", "hidden"]).optional(),
  displayOrder: z.number().int().optional(),
});

export async function GET() {
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser.id || !isSuperAdminRole(sessionUser)) {
      return NextResponse.json({ message: "无权访问。" }, { status: 403 });
    }

    const entries = await listAllAdmin();
    return NextResponse.json({ data: entries });
  } catch (error) {
    if (isMissingRelationError(error)) {
      return NextResponse.json({ data: [] });
    }
    console.error("[admin/hall-of-fame:GET]", error);
    return NextResponse.json(
      { message: "获取名人堂列表失败。" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!sessionUser.id || !isSuperAdminRole(sessionUser)) {
      return NextResponse.json({ message: "无权访问。" }, { status: 403 });
    }

    const body = createSchema.parse(await request.json());
    const nextStatus = body.status ?? "invited";
    if (nextStatus !== "invited" && !body.tag.trim()) {
      return NextResponse.json(
        { message: "非邀请状态必须填写名人堂标签。" },
        { status: 400 },
      );
    }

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

    const entry = await createHallOfFameEntry(
      {
        userId: userRow.id,
        tag: sanitizePlainText(body.tag, { allowNewline: false }),
        bio:
          sanitizeOptionalText(body.bio, {
            emptyToNull: true,
          }) ?? undefined,
        adminBio: sanitizeOptionalText(body.adminBio, {
          emptyToNull: true,
        }),
        status: nextStatus,
        displayOrder: body.displayOrder,
      },
      sessionUser.id,
    );

    return NextResponse.json({ data: entry }, { status: 201 });
  } catch (error) {
    if (error instanceof z.ZodError) {
      const message = error.issues.map((issue) => issue.message).join("；");
      return NextResponse.json({ message }, { status: 400 });
    }
    if (isMissingRelationError(error)) {
      return NextResponse.json(
        { message: "名人堂功能尚未初始化，请先执行数据库迁移。" },
        { status: 503 },
      );
    }
    console.error("[admin/hall-of-fame:POST]", error);
    return NextResponse.json({ message: "创建失败。" }, { status: 500 });
  }
}
