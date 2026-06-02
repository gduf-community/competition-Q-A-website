import { NextResponse } from "next/server";

import {
  assignableUserRoles,
  getRoleColorClass,
  getRoleLabel,
} from "@/lib/auth/role-utils";
import { isSuperAdminRole } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { listCompetitions } from "@/server/repositories/competition-repository";
import {
  describeRolePermissions,
  listAdminUsers,
} from "@/server/repositories/user-repository";

export async function GET() {
  const sessionUser = await getSessionUser();
  if (!isSuperAdminRole(sessionUser)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  const [users, competitions] = await Promise.all([
    listAdminUsers(),
    listCompetitions(),
  ]);

  return NextResponse.json({
    users,
    competitions: competitions.map((item) => ({
      id: item.id,
      title: item.title,
    })),
    roleCatalog: assignableUserRoles.map((role) => ({
      role,
      label: getRoleLabel(role),
      colorClass: getRoleColorClass(role),
      description: describeRolePermissions(role),
    })),
  });
}
