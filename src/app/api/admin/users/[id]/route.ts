import { NextResponse } from "next/server";
import { z } from "zod";

import { assignableUserRoles } from "@/lib/auth/role-utils";
import {
  canDeleteUsers,
  canManageUserRoles,
  isSuperAdminRole,
} from "@/lib/auth/authorization";
import { reportEvent } from "@/lib/server/observability";
import { updateClubAdminAssignment } from "@/server/services/club-content-service";
import { buildClubPermissionActor } from "@/server/permissions/club-permissions";
import { ClubValidationError, getClubErrorMessage, mapClubErrorToStatus } from "@/server/errors/club-errors";
import { withApiGuard } from "@/lib/security/api-guard";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { readBoundedJson } from "@/app/api/club-error-response";
import {
  deleteUserWithRelatedData,
  getAdminUserById,
  getAdminUserProfile,
  updateAdminUser,
} from "@/server/repositories/user-repository";

const singleLine = (max: number) => z.string().max(max).transform(value => sanitizePlainText(value, { allowNewline: false }));

const updateUserSchema = z
  .object({
    status: z.enum(["active", "pending_verification", "disabled"]).optional(),
    profile: z.object({
      name: singleLine(100).pipe(z.string().min(1, "姓名不能为空")),
      nickname: singleLine(100),
      gender: z.enum(["male", "female", "other"]).nullable(),
      birthday: z.union([z.literal(""), z.iso.date()]),
      studentNo: z.union([z.literal(""), z.string().length(9).regex(/^[A-Za-z0-9]{9}$/)], "学号须为恰好9位字母或数字"),
      college: singleLine(120),
      major: singleLine(120),
      className: singleLine(120),
      grade: singleLine(64),
      phone: singleLine(64),
    }).partial().strict().refine(fields => Object.keys(fields).length > 0, "请填写要修改的资料").optional(),
    clubAssignment: z.object({
      clubSlug: z.string().trim().min(1),
      action: z.enum(["grant", "revoke"]),
      expectedAssignmentId: z.uuid().nullable(),
      expiresAt: z.iso.datetime().nullable().optional(),
    }).strict().optional(),
    roleAssignments: z
      .array(
        z.object({
          role: z.enum(assignableUserRoles),
          competitionId: z.string().trim().min(1).nullable().optional(),
        }),
      )
      .max(1000, "角色赋权最多1000项")
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.profile && !value.status && !value.roleAssignments && !value.clubAssignment) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "至少提供一项更新字段",
      });
    }

    for (const [index, assignment] of (value.roleAssignments ?? []).entries()) {
      if (assignment.role === "competition_admin" && !assignment.competitionId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["roleAssignments", index, "competitionId"],
          message: "比赛管理员必须指定比赛作用域",
        });
      }
    }
  });

function hasProtectedRole(target: NonNullable<Awaited<ReturnType<typeof getAdminUserById>>>) {
  return target.roleAssignments.some((item) =>
    ["super_admin", "temporary_admin", "security_admin"].includes(item.role),
  );
}

function assertUserRoleAssignmentLimit(count: number) {
  if (count > 1000) throw new ClubValidationError("用户赋权超过1000项，请先整理后重试。", "COLLECTION_LIMIT_EXCEEDED", 413);
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withApiGuard(request, {
    scope: "api:admin:users:profile", auth: true, requireCurrentAuthorization: true,
    permission(sessionUser) {
      if (!canManageUserRoles(sessionUser)) throw new Error("Forbidden.");
    },
    redactErrorDetails: true,
    rateLimit: { namespace: "api:admin:users:profile", limit: 60, windowMs: 60_000 },
  }, async () => {
    const { id } = await params;
    const profile = z.guid().safeParse(id).success ? await getAdminUserProfile(id) : null;
    if (!profile) return NextResponse.json({ message: "用户不存在" }, { status: 404 });
    return NextResponse.json({ profile });
  });
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:users:update",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:admin:users:update",
        limit: 20,
        windowMs: 60_000,
        message: "用户权限更新过于频繁，请稍后再试。",
      },
      permission(sessionUser) {
        if (!canManageUserRoles(sessionUser)) throw new Error("Forbidden.");
      },
      redactErrorDetails: true,
      onError(error) {
        if (error instanceof z.ZodError) {
          return NextResponse.json({ message: error.issues[0]?.message ?? "输入不合法。" }, { status: 422 });
        }
        const message = getClubErrorMessage(error, "更新用户失败，请稍后重试。");
        return NextResponse.json({ message, ...(error instanceof ClubValidationError ? { code: error.code } : {}) }, { status: mapClubErrorToStatus(error) ?? 400 });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await params;
      const body = updateUserSchema.parse(await readBoundedJson(guardedRequest));

      const existing = await getAdminUserById(id);
      if (!existing) {
        return NextResponse.json({ message: "用户不存在" }, { status: 404 });
      }

      if (body.roleAssignments) {
        const retainedClubGrants = existing.roleAssignments.filter(item => item.scopeType === "club").length;
        assertUserRoleAssignmentLimit(retainedClubGrants + Math.max(1, body.roleAssignments.length));
      } else if (body.clubAssignment?.action === "revoke") {
        assertUserRoleAssignmentLimit(existing.roleAssignments.filter(item => item.id !== body.clubAssignment?.expectedAssignmentId).length);
      } else {
        const newClubGrant = body.clubAssignment?.action === "grant" && !existing.roleAssignments.some(item =>
          item.scopeType === "club" && item.clubSlug === body.clubAssignment?.clubSlug);
        assertUserRoleAssignmentLimit(existing.roleAssignments.length + (newClubGrant ? 1 : 0));
      }

      let updated = existing;
      if (body.clubAssignment) {
        if (body.profile || body.status || body.roleAssignments) return NextResponse.json({ message: "社团授权须单独提交，避免部分更新。" }, { status: 422 });
        updated = await updateClubAdminAssignment(buildClubPermissionActor(sessionUser), id, body.clubAssignment, { operatorName: sessionUser.name });
      } else {
        updated = await updateAdminUser({
            userId: id, status: body.status, profile: body.profile,
            assignments: body.roleAssignments?.map((item) => ({
              role: item.role,
              competitionId: item.competitionId ?? null,
            })),
            grantedBy: sessionUser.id,
            referrer: guardedRequest.headers.get("referer"),
          });
      }
      return NextResponse.json({ user: updated });
    },
  );
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:users:delete",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:admin:users:delete",
        limit: 10,
        windowMs: 60_000,
        message: "删除用户操作过于频繁，请稍后再试。",
      },
      permission(sessionUser) {
        if (!canDeleteUsers(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
        const message = error instanceof Error ? error.message : "删除用户失败";
        return NextResponse.json({ message }, { status: 400 });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await params;
      if (sessionUser.id === id) {
        return NextResponse.json({ message: "不允许删除当前登录账号" }, { status: 400 });
      }

      const existing = await getAdminUserById(id);
      if (!existing) {
        return NextResponse.json({ message: "用户不存在" }, { status: 404 });
      }

      if (!isSuperAdminRole(sessionUser) && hasProtectedRole(existing)) {
        return NextResponse.json(
          { message: "安全权限不可删除受保护管理员账号" },
          { status: 403 },
        );
      }

      const deletedUser = await deleteUserWithRelatedData(id);

      await reportEvent({
        userId: sessionUser.id!,
        eventType: "admin.user.deleted",
        targetType: "user",
        targetId: id,
        sourcePage: "/api/admin/users/[id]",
        referrer: guardedRequest.headers.get("referer"),
        metadata: {
          method: guardedRequest.method,
          deletedUserName: deletedUser.name,
          deletedUserEmailHash: deletedUser.emailHash,
          deletedUserEmailMasked: deletedUser.emailMasked,
          deletedUserRoles: existing.roleAssignments.map((item) => item.role),
        },
      });

      return NextResponse.json({
        message: "用户及其关联数据已删除",
      });
    },
  );
}
