import { NextResponse } from "next/server";
import { z } from "zod";

import { isSuperAdminRole } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { isMissingRelationError } from "@/lib/db/errors";
import { assertSameOrigin } from "@/lib/security/origin-guard";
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

export async function POST(request: Request, ctx: RouteContext) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!sessionUser.id || !isSuperAdminRole(sessionUser)) {
      return NextResponse.json({ message: "无权访问。" }, { status: 403 });
    }

    const { id } = await ctx.params;
    const body = reviewSchema.parse(await request.json());
    const sanitizedComment =
      sanitizeOptionalText(body.comment, { emptyToNull: true }) ?? undefined;

    if (body.action === "offline") {
      await adminOfflinePost(id, sessionUser.id, sanitizedComment);
    } else {
      await reviewPost(id, body.action, sessionUser.id, sanitizedComment);
    }

    return NextResponse.json({ success: true });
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
    const message = error instanceof Error ? error.message : "审核失败。";
    console.error("[admin/experience-posts/[id]/review]", error);
    return NextResponse.json({ message }, { status: 500 });
  }
}
