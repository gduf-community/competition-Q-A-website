import type { UserRole } from "@/lib/types";

export const adminRoles: UserRole[] = ["super_admin", "competition_admin"];

export const dashboardRoles: UserRole[] = [
  "super_admin",
  "competition_admin",
  "supervisor",
];

export function isAdminRole(role: UserRole) {
  return adminRoles.includes(role);
}

export function canAccessDashboard(role: UserRole) {
  return dashboardRoles.includes(role);
}

export function isContentManagerRole(role: UserRole) {
  return role === "super_admin" || role === "competition_admin" || role === "content_editor";
}

export function isSuperAdminRole(role: UserRole) {
  return role === "super_admin";
}
