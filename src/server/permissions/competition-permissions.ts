import type { UserRole } from "@/lib/types";

import { normalizeUserRole } from "@/lib/auth/role-utils";

export interface PermissionActor {
  role: UserRole;
  scopedCompetitionIds?: string[];
}

function isGlobalBusinessRole(role: UserRole) {
  const normalizedRole = normalizeUserRole(role);
  return (
    normalizedRole === "super_admin" ||
    normalizedRole === "temporary_admin" ||
    normalizedRole === "business_admin"
  );
}

function hasCompetitionScope(
  actor: PermissionActor,
  competitionId: string | undefined,
) {
  if (isGlobalBusinessRole(actor.role)) {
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
  const normalizedRole = normalizeUserRole(actor.role);
  if (
    !isGlobalBusinessRole(actor.role) &&
    normalizedRole !== "competition_admin"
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
  const normalizedRole = normalizeUserRole(actor.role);
  if (
    !isGlobalBusinessRole(actor.role) &&
    normalizedRole !== "competition_admin"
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
  const normalizedRole = normalizeUserRole(actor.role);
  if (
    !isGlobalBusinessRole(actor.role) &&
    normalizedRole !== "competition_admin"
  ) {
    throw new Error("当前角色无权编辑比赛内容");
  }

  if (!hasCompetitionScope(actor, competitionId)) {
    throw new Error("当前角色不在该比赛作用域内，无法编辑该比赛内容");
  }
}
