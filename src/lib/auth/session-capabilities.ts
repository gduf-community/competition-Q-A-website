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
import { getRegistrationDataScope } from "@/server/permissions/registration-data-permissions";

export function getSessionCapabilities(user: RoleCarrier & { scopedClubSlugs?: string[]; id?: string; source?: SessionUser["source"]; registrationGrants?: SessionUser["registrationGrants"] }) {
  const canAccessClubManagement = isSuperAdminRole(user) || (typeof user === "object" && !Array.isArray(user) && Boolean(user.scopedClubSlugs?.length));
  const actor: Pick<SessionUser, "id" | "source" | "registrationGrants"> = typeof user === "object" && !Array.isArray(user)
    ? { id: user.id, source: user.source ?? "anonymous", registrationGrants: user.registrationGrants }
    : { source: "anonymous" };
  const registrationPII = getRegistrationDataScope(actor).grants.length > 0;
  const awards = getOfficialAwardsCapabilities(actor);
  return {
    ...awards,
    canReadRegistrationPII: registrationPII,
    canExportRegistrationPII: registrationPII,
    canAccessDashboard: canAccessDashboard(user) || canAccessClubManagement || awards.canReadOfficialAwards,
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
