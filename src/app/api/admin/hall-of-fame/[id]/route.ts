import { NextResponse } from "next/server";
import { z } from "zod";

import { isSuperAdminRole } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { isMissingRelationError } from "@/lib/db/errors";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import {
  sanitizeOptionalText,
  sanitizePlainText,
} from "@/lib/security/text-sanitize";
import {
  deleteHallOfFameEntry,
  getOneAdmin,
  updateHallOfFameEntry,
} from "@/server/repositories/hall-of-fame-repository";

const updateSchema = z.object({
  tag: z.string().max(120).optional(),
  bio: z.string().max(2000).optional(),
  adminBio: z.string().max(2000).nullable().optional(),
  status: z.enum(["invited", "candidate", "active", "hidden"]).optional(),
  displayOrder: z.number().int().optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(_request: Request, ctx: RouteContext) {
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser.id || !isSuperAdminRole(sessionUser)) {
      return NextResponse.json({ message: "无权访问。" }, { status: 403 });
    }

    const { id } = await ctx.params;
    const entry = await getOneAdmin(id);
    if (!entry) {
      return NextResponse.json({ message: "条目不存在。" }, { status: 404 });
    }

    return NextResponse.json({ data: entry });
  } catch (error) {
    if (isMissingRelationError(error)) {
      return NextResponse.json(
        { message: "名人堂功能尚未初始化，请先执行数据库迁移。" },
        { status: 503 },
      );
    }
    console.error("[admin/hall-of-fame/[id]:GET]", error);
    return NextResponse.json({ message: "获取失败。" }, { status: 500 });
  }
}

export async function PUT(request: Request, ctx: RouteContext) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!sessionUser.id || !isSuperAdminRole(sessionUser)) {
      return NextResponse.json({ message: "无权访问。" }, { status: 403 });
    }

    const { id } = await ctx.params;
    const body = updateSchema.parse(await request.json());
    const existing = await getOneAdmin(id);
    if (!existing) {
      return NextResponse.json({ message: "条目不存在。" }, { status: 404 });
    }

    const nextStatus = body.status ?? existing.status;
    const nextTag =
      body.tag === undefined
        ? existing.tag
        : sanitizePlainText(body.tag, { allowNewline: false });

    if (nextStatus !== "invited" && !nextTag.trim()) {
      return NextResponse.json(
        { message: "非邀请状态必须填写名人堂标签。" },
        { status: 400 },
      );
    }

    const entry = await updateHallOfFameEntry(id, {
      tag: nextTag,
      bio:
        body.bio === undefined ? undefined : sanitizePlainText(body.bio),
      adminBio: sanitizeOptionalText(body.adminBio, {
        emptyToNull: true,
      }),
      status: nextStatus,
      displayOrder: body.displayOrder,
    });

    return NextResponse.json({ data: entry });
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
    const message = error instanceof Error ? error.message : "更新失败。";
    console.error("[admin/hall-of-fame/[id]:PUT]", error);
    return NextResponse.json({ message }, { status: 500 });
  }
}

export async function DELETE(request: Request, ctx: RouteContext) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!sessionUser.id || !isSuperAdminRole(sessionUser)) {
      return NextResponse.json({ message: "无权访问。" }, { status: 403 });
    }

    const { id } = await ctx.params;
    await deleteHallOfFameEntry(id);
    return NextResponse.json({ success: true });
  } catch (error) {
    if (isMissingRelationError(error)) {
      return NextResponse.json(
        { message: "名人堂功能尚未初始化，请先执行数据库迁移。" },
        { status: 503 },
      );
    }
    console.error("[admin/hall-of-fame/[id]:DELETE]", error);
    return NextResponse.json({ message: "删除失败。" }, { status: 500 });
  }
}
