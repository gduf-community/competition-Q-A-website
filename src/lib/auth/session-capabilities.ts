import {
  canAccessDashboard,
  canManageSecurityCenter,
  canManageUserRoles,
  canReadAnalytics,
  canReadBusinessManagement,
  canReadRestrictedContentManagement,
  canReadUserManagement,
  isAdminRole,
  isSuperAdminRole,
  hasRole,
  type RoleCarrier,
} from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { getOfficialAwardsCapabilities } from "@/server/permissions/official-awards-permissions";

export function getSessionCapabilities(user: RoleCarrier & { scopedClubSlugs?: string[]; id?: string; source?: SessionUser["source"]; registrationGrants?: SessionUser["registrationGrants"] }) {
  const canAccessClubManagement = isSuperAdminRole(user) || (typeof user === "object" && !Array.isArray(user) && Boolean(user.scopedClubSlugs?.length));
  const registrationPII = (typeof user === "string" ? [user] : Array.isArray(user) ? user : user.roles ?? [user.role]).some(role => role === "super_admin" || role === "business_admin" || role === "competition_admin");
  return {
    ...getOfficialAwardsCapabilities(typeof user === "object" && !Array.isArray(user) ? { id: user.id, source: user.source ?? "anonymous", registrationGrants: user.registrationGrants } : { source: "anonymous" }),
    canReadRegistrationPII: registrationPII,
    canExportRegistrationPII: registrationPII,
    canAccessDashboard: canAccessDashboard(user) || canAccessClubManagement,
    canAccessClubManagement,
    canModerateClubContent: isSuperAdminRole(user) || hasRole(user, "business_admin"),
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
