import { NextResponse } from "next/server";
import { z } from "zod";

import { hasRole, isSuperAdminRole } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { HALL_OF_FAME_ERROR_STATUS, hallOfFameRevisionSchema } from "@/lib/contracts/hall-of-fame";
import { isMissingRelationError } from "@/lib/db/errors";
import { withApiGuard } from "@/lib/security/api-guard";
import {
  sanitizeOptionalText,
  sanitizePlainText,
} from "@/lib/security/text-sanitize";
import {
  deleteHallOfFameEntry,
  getOneAdmin,
  updateHallOfFameEntry,
} from "@/server/repositories/hall-of-fame-repository";
import { activateHallOfFame, HallEnrollmentError, readEnrollmentJson } from "@/server/services/hall-of-fame-enrollment-service";
import { HallPortraitError } from "@/server/services/hall-of-fame-portrait-service";

const updateSchema = z.object({
  tag: z.string().max(120).optional(),
  bio: z.string().max(2000).optional(),
  adminBio: z.string().max(2000).nullable().optional(),
  status: z.enum(["invited", "candidate", "active"]).optional(),
  displayOrder: z.number().int().min(-2147483648).max(2147483647).optional(),
  expectedRevision: hallOfFameRevisionSchema.optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

function mapHallOfFameMutationError(
  error: unknown,
  fallbackMessage: string,
) {
  if (error instanceof HallEnrollmentError) {
    return { code: error.code, status: HALL_OF_FAME_ERROR_STATUS[error.code], message: error.message };
  }
  if (error instanceof HallPortraitError) return { status: error.status, message: error.message };
  if (error instanceof z.ZodError) {
    const message = error.issues.map((issue) => issue.message).join("；");
    return { status: 400, message };
  }

  if (error instanceof SyntaxError) {
    return { status: 400, message: "请求体格式不正确。" };
  }

  if (isMissingRelationError(error)) {
    return {
      status: 503,
      message: "名人堂功能尚未初始化，请先执行数据库迁移。",
    };
  }

  if (error instanceof Error && error.message === "Hall of fame entry not found.") {
    return { status: 404, message: "条目不存在。" };
  }

  return { status: 500, message: fallbackMessage };
}

export async function GET(_request: Request, ctx: RouteContext) {
  try {
    const sessionUser = await getSessionUser();
    if (
      !sessionUser.id ||
      (!isSuperAdminRole(sessionUser) && !hasRole(sessionUser, "supervisor"))
    ) {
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
  return withApiGuard(
    request,
    {
      scope: "api:admin:hall-of-fame:update",
      auth: true,
      requireCurrentAuthorization: true,
      redactErrorDetails: true,
      permission(sessionUser) {
        if (!isSuperAdminRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      rateLimit: {
        namespace: "api:admin:hall-of-fame:update",
        limit: 20,
        windowMs: 60_000,
        message: "更新操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapHallOfFameMutationError(error, "更新失败。");
        return NextResponse.json(
          { code: mapped.code, message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const id = z.string().uuid().parse((await ctx.params).id);
      const body = updateSchema.parse(await readEnrollmentJson(guardedRequest));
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

      const edits = {
        tag: nextTag,
        bio:
          body.bio === undefined ? undefined : sanitizePlainText(body.bio),
        adminBio: sanitizeOptionalText(body.adminBio, {
          emptyToNull: true,
        }),
        displayOrder: body.displayOrder,
      };
      if (nextStatus === "active" && existing.status !== "active") {
        return NextResponse.json({ data: await activateHallOfFame(id, sessionUser.id!, body.expectedRevision, edits) });
      }
      const entry = await updateHallOfFameEntry(id, {
        ...edits,
        // Keep an already active entry active through data edits without reactivating a hidden one.
        status: nextStatus === "active" ? undefined : body.status,
      });

      return NextResponse.json({ data: entry });
    },
  );
}

export async function DELETE(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:hall-of-fame:delete",
      auth: true,
      permission(sessionUser) {
        if (!isSuperAdminRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      rateLimit: {
        namespace: "api:admin:hall-of-fame:delete",
        limit: 10,
        windowMs: 60_000,
        message: "删除操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapHallOfFameMutationError(error, "删除失败。");
        return NextResponse.json(
          { message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async () => {
      const { id } = await ctx.params;
      await deleteHallOfFameEntry(id);
      return NextResponse.json({ success: true });
    },
  );
}
