import {
  canAccessDashboard,
  canManageSecurityCenter,
  canManageUserRoles,
  canReadAnalytics,
  canReadBusinessManagement,
  canReadRestrictedContentManagement,
  canReadUserManagement,
  isAdminRole,
  type RoleCarrier,
} from "@/lib/auth/authorization";

export function getSessionCapabilities(user: RoleCarrier) {
  const registrationPII = (typeof user === "string" ? [user] : Array.isArray(user) ? user : user.roles ?? [user.role]).some(role => role === "super_admin" || role === "business_admin" || role === "competition_admin");
  return {
    canReadRegistrationPII: registrationPII,
    canExportRegistrationPII: registrationPII,
    canAccessDashboard: canAccessDashboard(user),
    canReadAnalytics: canReadAnalytics(user),
    canReadBusinessManagement: canReadBusinessManagement(user),
    canReadRestrictedContentManagement:
      canReadRestrictedContentManagement(user),
    canReadUserManagement: canReadUserManagement(user),
    canManageUserRoles: canManageUserRoles(user),
    canManageSecurityCenter: canManageSecurityCenter(user),
    canManageCompetitions: isAdminRole(user),
  };
}

export type SessionCapabilities = ReturnType<typeof getSessionCapabilities>;
