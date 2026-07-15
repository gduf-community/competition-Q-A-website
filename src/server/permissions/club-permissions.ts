import type { UserRole } from "@/lib/types";
import { normalizeUserRole } from "@/lib/auth/role-utils";
import { ClubForbiddenError } from "@/server/errors/club-errors";

/** 仅 draft / rejected / offline 状态可编辑 */
export const EDITABLE_CLUB_CONTENT_STATUSES = [
  "draft",
  "rejected",
  "offline",
] as const;

export interface ClubPermissionActor {
  userId: string;
  role: UserRole;
  roles: UserRole[];
  /** 该用户当前有效管理的社团 slug 列表，来自 club_admin 表，一次请求内查询一次并缓存 */
  managedClubSlugs: string[];
}

export interface ClubSessionUserLike {
  id?: string;
  role: UserRole;
  roles: UserRole[];
}

/**
 * 根据 session 用户构建 ClubPermissionActor。
 * 平台管理员跳过 club_admin 表查询，因为其管理范围不依赖绑定关系。
 */
export async function buildClubPermissionActor(
  sessionUser: ClubSessionUserLike,
  loadManagedClubSlugs: (userId: string) => Promise<string[]>,
): Promise<ClubPermissionActor> {
  if (!sessionUser.id) {
    throw new ClubForbiddenError("请先登录。");
  }
  const managedClubSlugs = isPlatformAdminRole(sessionUser.role)
    ? []
    : await loadManagedClubSlugs(sessionUser.id);

  return {
    userId: sessionUser.id,
    role: sessionUser.role,
    roles: sessionUser.roles,
    managedClubSlugs,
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
export function isClubManager(actor: ClubPermissionActor, clubSlug: string) {
  if (isPlatformAdminRole(actor.role)) return true;
  return actor.managedClubSlugs.includes(clubSlug);
}

/** 断言：可以管理指定社团的内容（创建 / 列表 / CRUD 入口） */
export function assertCanManageClubContent(
  actor: ClubPermissionActor,
  clubSlug: string,
) {
  if (!isClubManager(actor, clubSlug)) {
    throw new ClubForbiddenError("无权管理该社团内容。");
  }
}

/** 断言：可以审核社团内容（平台管理员：super_admin / temporary_admin / business_admin） */
export function assertCanReviewClubContent(actor: { role: UserRole }) {
  if (!isPlatformAdminRole(actor.role)) {
    throw new ClubForbiddenError("当前角色无权审核社团内容。");
  }
}

/**
 * 断言：可以绑定/解绑社团管理员。
 * 仅 super_admin / temporary_admin 有权限；business_admin 只能审核，不能管理绑定关系。
 */
export function assertCanManageClubAdmins(actor: { role: UserRole }) {
  const normalized = normalizeUserRole(actor.role);
  if (normalized !== "super_admin" && normalized !== "temporary_admin") {
    throw new ClubForbiddenError("当前角色无权管理社团管理员。");
  }
}

/**
 * 断言：可以编辑指定内容。
 * 校验顺序：
 *   1. 内容所属社团与路径 slug 一致（防路径篡改）
 *   2. 当前用户是该社团管理员
 *   3. 内容状态允许编辑（放在权限检查之后，避免向无权限用户泄露状态）
 */
export function assertCanEditContent(
  actor: ClubPermissionActor,
  content: { clubSlug: string; status: string },
  pathClubSlug: string,
) {
  if (content.clubSlug !== pathClubSlug) {
    throw new ClubForbiddenError("内容不属于该社团。");
  }
  assertCanManageClubContent(actor, content.clubSlug);
  if (
    !EDITABLE_CLUB_CONTENT_STATUSES.includes(
      content.status as (typeof EDITABLE_CLUB_CONTENT_STATUSES)[number],
    )
  ) {
    throw new ClubForbiddenError("当前状态不可编辑。");
  }
}
