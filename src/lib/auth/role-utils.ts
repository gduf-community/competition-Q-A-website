import type { UserRole } from "@/lib/types";

export type AssignableUserRole = Exclude<
  UserRole,
  "content_editor" | "club_admin"
>;

export const assignableUserRoles: AssignableUserRole[] = [
  "super_admin",
  "business_admin",
  "competition_admin",
  "analytics_viewer",
  "security_admin",
  "temporary_admin",
  "supervisor",
  "teacher_user",
  "student_user",
];

export const roleLabelMap: Record<AssignableUserRole, string> = {
  super_admin: "超级管理员",
  business_admin: "业务管理员",
  competition_admin: "比赛管理员",
  analytics_viewer: "数据分析",
  security_admin: "安全权限",
  temporary_admin: "临时管理员",
  supervisor: "督导",
  teacher_user: "教师用户",
  student_user: "学生用户",
};

const primaryRoleOrder: AssignableUserRole[] = [
  "teacher_user",
  "super_admin",
  "temporary_admin",
  "business_admin",
  "competition_admin",
  "security_admin",
  "analytics_viewer",
  "supervisor",
  "student_user",
];

export function normalizeUserRole(role: UserRole): AssignableUserRole {
  if (role === "content_editor") {
    return "business_admin";
  }
  // 社团管理员是社团范围内的角色，其平台主角色视为学生用户。
  if (role === "club_admin") {
    return "student_user";
  }
  return role;
}

export function dedupeRoles(roles: UserRole[]) {
  return [...new Set(roles.map(normalizeUserRole))];
}

export function pickPrimaryRole(roles: UserRole[]) {
  const normalized = dedupeRoles(roles);
  for (const role of primaryRoleOrder) {
    if (normalized.includes(role)) {
      return role;
    }
  }
  return "student_user" as const;
}

export function getRoleLabel(role: UserRole) {
  return roleLabelMap[normalizeUserRole(role)];
}
