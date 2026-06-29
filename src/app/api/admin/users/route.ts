import { NextResponse } from "next/server";

import {
  canDeleteUsers,
  canManageUserRoles,
  canReadUserManagement,
} from "@/lib/auth/authorization";
import { hasPermission } from "@/lib/admin-search/config";
import {
  assignableUserRoles,
  getRoleColorClass,
  getRoleLabel,
} from "@/lib/auth/role-utils";
import { getSessionUser } from "@/lib/auth/session";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { listCompetitions } from "@/server/repositories/competition-repository";
import {
  describeRolePermissions,
  listAdminUsers,
} from "@/server/repositories/user-repository";

export async function GET(request: Request) {
  const sessionUser = await getSessionUser();
  if (!canReadUserManagement(sessionUser)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  const url = new URL(request.url);
  const keyword = url.searchParams.get("keyword")?.trim() || undefined;
  const canSearchExactEmail = hasPermission(sessionUser, "user.search.email_exact");

  const [users, competitions] = await Promise.all([
    listAdminUsers({
      keyword,
      canSearchExactEmail,
    }),
    listCompetitions(),
  ]);

  return jsonWithPrivateNoStore({
    users,
    competitions: competitions.map((item) => ({
      id: item.id,
      title: item.title,
    })),
    permissions: {
      canManageRoles: canManageUserRoles(sessionUser),
      canDeleteUsers: canDeleteUsers(sessionUser),
      canSearchExactEmail,
    },
    roleCatalog: assignableUserRoles.map((role) => ({
      role,
      label: getRoleLabel(role),
      colorClass: getRoleColorClass(role),
      description:
        role === "security_admin"
          ? "可访问并读写安全中心，同时可只读用户管理并执行用户删除。"
          : describeRolePermissions(role),
    })),
  });
}
