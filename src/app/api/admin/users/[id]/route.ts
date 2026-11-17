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
import { ClubValidationError, mapClubErrorToStatus } from "@/server/errors/club-errors";
import { withApiGuard } from "@/lib/security/api-guard";
import { readBoundedJson } from "@/app/api/club-error-response";
import {
  deleteUserWithRelatedData,
  getAdminUserById,
  replaceUserRoleAssignments,
  updateUserStatus,
} from "@/server/repositories/user-repository";

const updateUserSchema = z
  .object({
    status: z.enum(["active", "pending_verification", "disabled"]).optional(),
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
    if (!value.status && !value.roleAssignments && !value.clubAssignment) {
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
        if (!canManageUserRoles(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
        const message = error instanceof Error ? error.message : "更新用户失败";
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
        if (body.status || body.roleAssignments) return NextResponse.json({ message: "社团授权须单独提交，避免部分更新。" }, { status: 422 });
        await updateClubAdminAssignment(buildClubPermissionActor(sessionUser), id, body.clubAssignment, { operatorName: sessionUser.name });
        updated = (await getAdminUserById(id)) ?? updated;
      }
      if (body.status) {
        updated = (await updateUserStatus(id, body.status)) ?? updated;
      }

      if (body.roleAssignments) {
        updated =
          (await replaceUserRoleAssignments({
            userId: id,
            assignments: body.roleAssignments.map((item) => ({
              role: item.role,
              competitionId: item.competitionId ?? null,
            })),
            grantedBy: sessionUser.id,
          })) ?? updated;
      }

      await reportEvent({
        userId: sessionUser.id ?? null,
        eventType: "admin.user.updated",
        targetType: "user",
        targetId: id,
        sourcePage: "/api/admin/users/[id]",
        referrer: guardedRequest.headers.get("referer"),
        metadata: {
          method: guardedRequest.method,
          fromStatus: existing.status,
          toStatus: body.status ?? existing.status,
          fromRoles: existing.roleAssignments.map((item) => item.role),
          toRoles:
            body.roleAssignments?.map((item) => item.role) ??
            existing.roleAssignments.map((item) => item.role),
        },
      });

      // A concurrent grant may change readback after the command committed.
      // Fail explicitly instead of returning an unbounded or truncated role set.
      assertUserRoleAssignmentLimit(updated.roleAssignments.length);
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
