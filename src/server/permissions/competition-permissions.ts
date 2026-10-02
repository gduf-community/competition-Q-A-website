import type { UserRole } from "@/lib/types";

import { hasRole } from "@/lib/auth/authorization";

export interface PermissionActor {
  role: UserRole;
  roles?: UserRole[];
  scopedCompetitionIds?: string[];
}

function isGlobalBusinessRole(actor: PermissionActor) {
  return hasRole(actor, "super_admin") || hasRole(actor, "temporary_admin") || hasRole(actor, "business_admin");
}

function hasCompetitionScope(
  actor: PermissionActor,
  competitionId: string | undefined,
) {
  if (isGlobalBusinessRole(actor)) {
    return true;
  }

  if (!competitionId) {
    return false;
  }

  if (!actor.scopedCompetitionIds || actor.scopedCompetitionIds.length === 0) {
    return false;
  }

  return actor.scopedCompetitionIds.includes(competitionId);
}

export function assertCanReviewApplications(
  actor: PermissionActor,
  competitionId?: string,
) {
  if (
    !isGlobalBusinessRole(actor) &&
    !hasRole(actor, "competition_admin")
  ) {
    throw new Error("当前角色无权执行报名审核");
  }
  if (!hasCompetitionScope(actor, competitionId)) {
    throw new Error("当前角色不在该比赛作用域内，无法审核该报名");
  }
}

export function assertCanManageCompetitions(
  actor: PermissionActor,
  competitionId?: string,
) {
  if (
    !isGlobalBusinessRole(actor) &&
    !hasRole(actor, "competition_admin")
  ) {
    throw new Error("当前角色无权管理比赛");
  }
  if (!hasCompetitionScope(actor, competitionId)) {
    throw new Error("当前角色不在该比赛作用域内，无法管理该比赛");
  }
}

export function assertCanEditCompetitionContent(
  actor: PermissionActor,
  competitionId: string,
) {
  if (
    !isGlobalBusinessRole(actor) &&
    !hasRole(actor, "competition_admin")
  ) {
    throw new Error("当前角色无权编辑比赛内容");
  }

  if (!hasCompetitionScope(actor, competitionId)) {
    throw new Error("当前角色不在该比赛作用域内，无法编辑该比赛内容");
  }
}

export function hasGlobalApplicationReadScope(actor: PermissionActor) {
  return isGlobalBusinessRole(actor) || hasRole(actor, "supervisor");
}

export function canReadCompetitionApplications(actor: PermissionActor, competitionId: string) {
  if (hasGlobalApplicationReadScope(actor)) return true;
  return hasRole(actor, "competition_admin") && hasCompetitionScope(actor, competitionId);
}
