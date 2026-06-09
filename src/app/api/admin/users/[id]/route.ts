import { NextResponse } from "next/server";
import { z } from "zod";

import { assignableUserRoles } from "@/lib/auth/role-utils";
import {
  canDeleteUsers,
  canManageUserRoles,
  isSuperAdminRole,
} from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { reportEvent } from "@/lib/server/observability";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import {
  deleteUserWithRelatedData,
  getAdminUserById,
  replaceUserRoleAssignments,
  updateUserStatus,
} from "@/server/repositories/user-repository";

const updateUserSchema = z
  .object({
    status: z.enum(["active", "pending_verification", "disabled"]).optional(),
    roleAssignments: z
      .array(
        z.object({
          role: z.enum(assignableUserRoles),
          competitionId: z.string().trim().min(1).nullable().optional(),
        }),
      )
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.status && !value.roleAssignments) {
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

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!canManageUserRoles(sessionUser)) {
      return NextResponse.json({ message: "无权执行该操作" }, { status: 403 });
    }

    const { id } = await params;
    const body = updateUserSchema.parse(await request.json());

    const existing = await getAdminUserById(id);
    if (!existing) {
      return NextResponse.json({ message: "用户不存在" }, { status: 404 });
    }

    let updated = existing;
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
      referrer: request.headers.get("referer"),
      metadata: {
        method: request.method,
        fromStatus: existing.status,
        toStatus: body.status ?? existing.status,
        fromRoles: existing.roleAssignments.map((item) => item.role),
        toRoles:
          body.roleAssignments?.map((item) => item.role) ??
          existing.roleAssignments.map((item) => item.role),
      },
    });

    return NextResponse.json({ user: updated });
  } catch (error) {
    const message = error instanceof Error ? error.message : "更新用户失败";
    return NextResponse.json({ message }, { status: 400 });
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!canDeleteUsers(sessionUser)) {
      return NextResponse.json({ message: "无权执行该操作" }, { status: 403 });
    }
    if (!sessionUser.id) {
      return NextResponse.json({ message: "未登录" }, { status: 401 });
    }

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
      userId: sessionUser.id,
      eventType: "admin.user.deleted",
      targetType: "user",
      targetId: id,
      sourcePage: "/api/admin/users/[id]",
      referrer: request.headers.get("referer"),
      metadata: {
        method: request.method,
        deletedUserName: deletedUser.name,
        deletedUserEmailHash: deletedUser.emailHash,
        deletedUserEmailMasked: deletedUser.emailMasked,
        deletedUserRoles: existing.roleAssignments.map((item) => item.role),
      },
    });

    return NextResponse.json({
      message: "用户及其关联数据已删除",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "删除用户失败";
    return NextResponse.json({ message }, { status: 400 });
  }
}
