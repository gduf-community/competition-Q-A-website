import { NextResponse } from "next/server";
import { z } from "zod";

import { getSessionUser } from "@/lib/auth/session";
import { isDatabaseConfigured } from "@/lib/db/config";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { sanitizeOptionalText } from "@/lib/security/text-sanitize";
import {
  getForUser,
  createHallOfFameEntry,
} from "@/server/repositories/hall-of-fame-repository";

const applySchema = z.object({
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
      return NextResponse.json(
        { message: "数据库未配置。" },
        { status: 503 },
      );
    }

    const existing = await getForUser(sessionUser.id);
    if (existing) {
      return NextResponse.json(
        { message: "您已提交过申请，无需重复申请。" },
        { status: 409 },
      );
    }

    const body = applySchema.parse(await request.json());
    const sanitizedBio =
      sanitizeOptionalText(body.bio, { emptyToNull: true }) ?? "";

    const entry = await createHallOfFameEntry(
      {
        userId: sessionUser.id,
        tag: body.tag,
        bio: sanitizedBio,
        status: "candidate",
      },
      sessionUser.id,
    );

    return NextResponse.json({ id: entry.id, status: entry.status });
  } catch (error) {
    if (error instanceof z.ZodError) {
      const message = error.issues.map((e) => e.message).join("；");
      return NextResponse.json({ message }, { status: 400 });
    }
    console.error("[me/hall-of-fame:POST]", error);
    return NextResponse.json({ message: "申请失败。" }, { status: 500 });
  }
}
