import { NextResponse } from "next/server";
import { z } from "zod";

import { hasRole, isSuperAdminRole } from "@/lib/auth/authorization";
import {
  adminHallOfFameDeleteRequestSchema,
  HALL_OF_FAME_ERROR_STATUS,
  hallOfFameAdminUpdateRequestSchema,
  hallOfFameRevisionSchema,
  hallInvitationChangeSchema,
} from "@/lib/contracts/hall-of-fame";
import { isMissingRelationError } from "@/lib/db/errors";
import { withApiGuard } from "@/lib/security/api-guard";
import { HallEnrollmentError, readEnrollmentJson } from "@/server/services/hall-of-fame-enrollment-service";
import { changeHallInvitation, editHallOfFameAdmin, getHallOfFameAdmin, withdrawUnpublishedHallEntry } from "@/server/services/hall-of-fame-management-service";
import { HallPortraitError } from "@/server/services/hall-of-fame-portrait-service";

const legacyUpdateSchema = z.strictObject({
  tag: z.string().max(120).optional(),
  bio: z.string().max(2000).optional(),
  adminBio: z.string().max(2000).nullable().optional(),
  status: z.literal("active").optional(),
  displayOrder: z.number().int().min(-2147483648).max(2147483647).optional(),
  expectedRevision: hallOfFameRevisionSchema.optional(),
});
const updateSchema = z.union([hallOfFameAdminUpdateRequestSchema, legacyUpdateSchema]);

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

export async function GET(request: Request, ctx: RouteContext) {
  return withApiGuard(request, {
    scope: "api:admin:hall-of-fame:read", auth: true,
    requireCurrentAuthorization: true, redactErrorDetails: true,
    permission(user) {
      if (!isSuperAdminRole(user) && !hasRole(user, "supervisor")) throw new Error("Forbidden.");
    },
    onError(error) {
      const mapped = mapHallOfFameMutationError(error, "获取失败。");
      return NextResponse.json({ code: mapped.code, message: mapped.message }, { status: mapped.status });
    },
  }, async ({ sessionUser }) => {
    const id = z.string().uuid().parse((await ctx.params).id);
    const entry = await getHallOfFameAdmin(id, isSuperAdminRole(sessionUser));
    return entry ? NextResponse.json({ data: entry }) : NextResponse.json({ code: "NOT_FOUND", message: "条目不存在。" }, { status: 404 });
  });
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
        requireDistributedInProduction: true,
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
      const body = await readEnrollmentJson(guardedRequest);
      if (body && typeof body === "object" && "action" in body) {
        const change = hallInvitationChangeSchema.parse(body);
        await changeHallInvitation(id, sessionUser.id!, change);
        return NextResponse.json({ success: true });
      }
      const { expectedRevision, ...edit } = updateSchema.parse(body);
      if (edit.displayOrder !== undefined && (edit.displayOrder < -2147483648 || edit.displayOrder > 2147483647)) {
        return NextResponse.json({ code: "INVALID_INPUT", message: "排序值超出范围。" }, { status: 400 });
      }
      return NextResponse.json({ data: await editHallOfFameAdmin(id, sessionUser.id!, edit, expectedRevision) });
    },
  );
}

export async function DELETE(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:hall-of-fame:delete",
      auth: true,
      requireCurrentAuthorization: true,
      redactErrorDetails: true,
      permission(sessionUser) {
        if (!isSuperAdminRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      rateLimit: {
        namespace: "api:admin:hall-of-fame:delete",
        limit: 10,
        windowMs: 60_000,
        requireDistributedInProduction: true,
        message: "删除操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapHallOfFameMutationError(error, "删除失败。");
        return NextResponse.json(
          { code: mapped.code, message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const id = z.string().uuid().parse((await ctx.params).id);
      const { expectedRevision } = adminHallOfFameDeleteRequestSchema.parse(await readEnrollmentJson(guardedRequest));
      await withdrawUnpublishedHallEntry({ id, expectedRevision }, sessionUser.id!);
      return NextResponse.json({ success: true });
    },
  );
}
