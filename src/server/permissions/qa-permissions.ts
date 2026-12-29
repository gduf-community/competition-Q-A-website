import { hasRole, isSuperAdminRole } from "@/lib/auth/authorization";

import type { PermissionActor } from "./competition-permissions";

function hasCompetitionScope(actor: PermissionActor, competitionId: string) {
  if (
    isSuperAdminRole(actor) || hasRole(actor, "business_admin")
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
  if (hasRole(actor, "teacher_user")) throw new Error("教师账号仅可浏览公开内容。");
  if (isSuperAdminRole(actor)) return;
  if (actor.userId === questionAuthorId) return;
  throw new Error("只有提问者或管理员可以采纳回答。");
}

export function assertCanModerateQA(
  actor: PermissionActor,
  competitionId: string,
) {
  if (
    isSuperAdminRole(actor) || hasRole(actor, "business_admin")
  ) {
    return;
  }
  if (hasRole(actor, "competition_admin") && hasCompetitionScope(actor, competitionId)) {
    return;
  }
  throw new Error("当前角色无权管理该比赛的问答内容。");
}

export function assertCanDeleteOwnContent(
  actor: PermissionActor & { userId?: string },
  contentAuthorId: string,
  competitionId: string,
) {
  if (
    isSuperAdminRole(actor) || hasRole(actor, "business_admin")
  ) {
    return;
  }
  if (actor.userId === contentAuthorId) return;
  if (hasRole(actor, "competition_admin") && hasCompetitionScope(actor, competitionId)) {
    return;
  }
  throw new Error("只能删除自己发布的内容，或由管理员操作。");
}
