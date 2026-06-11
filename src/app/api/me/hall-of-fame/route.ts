import { NextResponse } from "next/server";
import { z } from "zod";

import { getSessionUser } from "@/lib/auth/session";
import { isDatabaseConfigured } from "@/lib/db/config";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { sanitizeOptionalText, sanitizePlainText } from "@/lib/security/text-sanitize";
import {
  createHallOfFameEntry,
  getForUser,
  updateHallOfFameEntry,
  withdrawHallOfFameApplication,
} from "@/server/repositories/hall-of-fame-repository";

const applySchema = z.object({
  tag: z.string().min(1).max(120),
  bio: z.string().max(500).optional(),
});

const updateSchema = z.object({
  tag: z.string().min(1).max(120),
  bio: z.string().max(500).optional(),
});

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "请先登录。" }, { status: 401 });
    }

    if (!isDatabaseConfigured()) {
      return NextResponse.json({ message: "数据库未配置。" }, { status: 503 });
    }

    const existing = await getForUser(sessionUser.id);
    if (existing) {
      return NextResponse.json(
        { message: "您已提交过申请，无需重复申请。" },
        { status: 409 },
      );
    }

    const body = applySchema.parse(await request.json());
    const entry = await createHallOfFameEntry(
      {
        userId: sessionUser.id,
        tag: sanitizePlainText(body.tag, { allowNewline: false }),
        bio: sanitizeOptionalText(body.bio, { emptyToNull: true }) ?? "",
        status: "candidate",
      },
      sessionUser.id,
    );

    return NextResponse.json({ id: entry.id, status: entry.status });
  } catch (error) {
    if (error instanceof z.ZodError) {
      const message = error.issues.map((issue) => issue.message).join("；");
      return NextResponse.json({ message }, { status: 400 });
    }
    console.error("[me/hall-of-fame:POST]", error);
    return NextResponse.json({ message: "申请失败。" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "请先登录。" }, { status: 401 });
    }

    if (!isDatabaseConfigured()) {
      return NextResponse.json({ message: "数据库未配置。" }, { status: 503 });
    }

    const existing = await getForUser(sessionUser.id);
    if (!existing) {
      return NextResponse.json(
        { message: "尚未申请名人堂，请先提交申请。" },
        { status: 404 },
      );
    }

    const body = updateSchema.parse(await request.json());
    const entry = await updateHallOfFameEntry(existing.id, {
      tag: sanitizePlainText(body.tag, { allowNewline: false }),
      bio: sanitizeOptionalText(body.bio, { emptyToNull: true }) ?? "",
    });

    return NextResponse.json({ id: entry.id, status: entry.status });
  } catch (error) {
    if (error instanceof z.ZodError) {
      const message = error.issues.map((issue) => issue.message).join("；");
      return NextResponse.json({ message }, { status: 400 });
    }
    console.error("[me/hall-of-fame:PUT]", error);
    return NextResponse.json({ message: "更新失败。" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "请先登录。" }, { status: 401 });
    }

    if (!isDatabaseConfigured()) {
      return NextResponse.json({ message: "数据库未配置。" }, { status: 503 });
    }

    await withdrawHallOfFameApplication(sessionUser.id);
    return NextResponse.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "撤销申请失败。";
    const status =
      message.includes("不存在") ? 404 : message.includes("仅待审核") ? 400 : 500;
    console.error("[me/hall-of-fame:DELETE]", error);
    return NextResponse.json({ message }, { status });
  }
}
