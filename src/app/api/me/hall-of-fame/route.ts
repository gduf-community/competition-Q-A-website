import { NextResponse } from "next/server";
import { z } from "zod";

import { getSessionUser } from "@/lib/auth/session";
import { isDatabaseConfigured } from "@/lib/db/config";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { sanitizeOptionalText, sanitizePlainText } from "@/lib/security/text-sanitize";
import {
  getForUser,
  updateHallOfFameEntry,
  withdrawHallOfFameApplication,
} from "@/server/repositories/hall-of-fame-repository";

const updateSchema = z.object({
  tag: z.string().min(1).max(120),
  bio: z.string().max(500).optional(),
});

const inviteOnlyMessage = "仅受超级管理员邀请的用户可填写名人堂资料。";

export async function POST() {
  return NextResponse.json({ message: inviteOnlyMessage }, { status: 403 });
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
    if (!existing || existing.status === "hidden") {
      return NextResponse.json({ message: inviteOnlyMessage }, { status: 403 });
    }

    const body = updateSchema.parse(await request.json());
    const entry = await updateHallOfFameEntry(existing.id, {
      tag: sanitizePlainText(body.tag, { allowNewline: false }),
      bio: sanitizeOptionalText(body.bio, { emptyToNull: true }) ?? "",
      status: existing.status === "invited" ? "candidate" : existing.status,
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
    const message = error instanceof Error ? error.message : "撤回失败。";
    const status = message.includes("不存在") ? 404 : 500;
    console.error("[me/hall-of-fame:DELETE]", error);
    return NextResponse.json({ message }, { status });
  }
}
