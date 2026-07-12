import type { UserRole } from "@/lib/types";
import { normalizeUserRole } from "@/lib/auth/role-utils";
import { ClubForbiddenError } from "@/server/errors/club-errors";

/** 可编辑的内容状态：仅草稿 / 已驳回 / 已下线可编辑 */
export const EDITABLE_CLUB_CONTENT_STATUSES = [
  "draft",
  "rejected",
  "offline",
] as const;

export interface ClubPermissionActor {
  userId: string;
  role: UserRole;
  roles: UserRole[];
  /** 该用户当前有效管理的社团 id 列表，来自 club_admin 表，一次请求内查询一次并缓存 */
  managedClubIds: string[];
}

export interface ClubSessionUserLike {
  id?: string;
  role: UserRole;
  roles: UserRole[];
}

/**
 * 根据 session 用户构建 ClubPermissionActor，一次请求内仅查询一次
 * managedClubIds（平台管理员跳过查询，因为其管理范围不依赖 club_admin 表）。
 */
export async function buildClubPermissionActor(
  sessionUser: ClubSessionUserLike,
  loadManagedClubIds: (userId: string) => Promise<string[]>,
): Promise<ClubPermissionActor> {
  if (!sessionUser.id) {
    throw new ClubForbiddenError("请先登录。");
  }
  const managedClubIds = isPlatformAdminRole(sessionUser.role)
    ? []
    : await loadManagedClubIds(sessionUser.id);

  return {
    userId: sessionUser.id,
    role: sessionUser.role,
    roles: sessionUser.roles,
    managedClubIds,
  };
}

/** 平台级管理员（可管理所有社团，无需 club_admin 绑定） */
export function isPlatformAdminRole(role: UserRole) {
  const normalized = normalizeUserRole(role);
  return (
    normalized === "super_admin" ||
    normalized === "temporary_admin" ||
    normalized === "business_admin"
  );
}

/** 判断当前 actor 是否是某社团的管理员（含平台管理员） */
export function isClubManager(actor: ClubPermissionActor, clubId: string) {
  if (isPlatformAdminRole(actor.role)) return true;
  return actor.managedClubIds.includes(clubId);
}

/** 断言：可以管理指定社团的内容（创建 / 列表 / CRUD 入口） */
export function assertCanManageClubContent(
  actor: ClubPermissionActor,
  clubId: string,
) {
  if (!isClubManager(actor, clubId)) {
    throw new ClubForbiddenError("无权管理该社团内容。");
  }
}

/** 断言：可以审核社团内容（仅平台管理员） */
export function assertCanReviewClubContent(actor: { role: UserRole }) {
  if (!isPlatformAdminRole(actor.role)) {
    throw new ClubForbiddenError("当前角色无权审核社团内容。");
  }
}

/** 断言：可以绑定/解绑社团管理员、管理社团基础信息（仅平台管理员） */
export function assertCanManageClubAdmins(actor: { role: UserRole }) {
  if (!isPlatformAdminRole(actor.role)) {
    throw new ClubForbiddenError("当前角色无权管理社团管理员。");
  }
}

/**
 * 断言：可以编辑指定内容。
 * 校验顺序：内容归属社团与路径参数一致（防路径篡改）→ 当前用户是该社团管理员
 * → 状态允许编辑（放在权限检查之后，避免向无权限用户泄露内容状态）。
 */
export function assertCanEditContent(
  actor: ClubPermissionActor,
  content: { clubId: string; status: string },
  pathClubId: string,
) {
  if (content.clubId !== pathClubId) {
    throw new ClubForbiddenError("内容不属于该社团。");
  }
  assertCanManageClubContent(actor, content.clubId);
  if (
    !EDITABLE_CLUB_CONTENT_STATUSES.includes(
      content.status as (typeof EDITABLE_CLUB_CONTENT_STATUSES)[number],
    )
  ) {
    throw new ClubForbiddenError("当前状态不可编辑。");
  }
}
