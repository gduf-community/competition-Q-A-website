import { normalizeUserRole } from "@/lib/auth/role-utils";

import type { PermissionActor } from "./competition-permissions";

function hasCompetitionScope(actor: PermissionActor, competitionId: string) {
  const normalizedRole = normalizeUserRole(actor.role);
  if (
    normalizedRole === "super_admin" ||
    normalizedRole === "temporary_admin" ||
    normalizedRole === "business_admin"
  ) {
    return true;
  }

  if (!actor.scopedCompetitionIds || actor.scopedCompetitionIds.length === 0) {
    return false;
  }

  return actor.scopedCompetitionIds.includes(competitionId);
}

export function assertCanAskQuestion(actor: PermissionActor) {
  if (!actor.role) {
    throw new Error("请先登录后再提问。");
  }
}

export function assertCanAnswer(actor: PermissionActor) {
  if (!actor.role) {
    throw new Error("请先登录后再回答。");
  }
}

export function assertCanComment(actor: PermissionActor) {
  if (!actor.role) {
    throw new Error("请先登录后再评论。");
  }
}

export function assertCanAcceptAnswer(
  actor: PermissionActor & { userId?: string },
  questionAuthorId: string,
) {
  const normalizedRole = normalizeUserRole(actor.role);
  if (normalizedRole === "super_admin" || normalizedRole === "temporary_admin") return;
  if (actor.userId === questionAuthorId) return;
  throw new Error("只有提问者或管理员可以采纳回答。");
}

export function assertCanModerateQA(
  actor: PermissionActor,
  competitionId: string,
) {
  const normalizedRole = normalizeUserRole(actor.role);
  if (
    [
      "super_admin",
      "temporary_admin",
      "business_admin",
    ].includes(normalizedRole)
  ) {
    return;
  }
  if (normalizedRole === "competition_admin" && hasCompetitionScope(actor, competitionId)) {
    return;
  }
  throw new Error("当前角色无权管理该比赛的问答内容。");
}

export function assertCanDeleteOwnContent(
  actor: PermissionActor & { userId?: string },
  contentAuthorId: string,
  competitionId: string,
) {
  const normalizedRole = normalizeUserRole(actor.role);
  if (
    ["super_admin", "temporary_admin", "business_admin"].includes(normalizedRole)
  ) {
    return;
  }
  if (actor.userId === contentAuthorId) return;
  if (normalizedRole === "competition_admin" && hasCompetitionScope(actor, competitionId)) {
    return;
  }
  throw new Error("只能删除自己发布的内容，或由管理员操作。");
}
