import type { UserRole } from "@/lib/types";
import { hasRole } from "@/lib/auth/authorization";
import {
  ClubForbiddenError,
  ClubStatusConflictError,
} from "@/server/errors/club-errors";

/**
 * 与 session 中 role/roles 字段兼容的最小角色载体。
 * 平台管理员判断必须同时参考 role（主角色）与 roles（含次要角色），
 * 否则主角色为 student_user、次要角色为管理角色的用户会被错误拒绝。
 */
export interface ClubRoleCarrier {
  role: UserRole;
  roles?: UserRole[];
}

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
  const managedClubSlugs = isPlatformAdminRole(sessionUser)
    ? []
    : await loadManagedClubSlugs(sessionUser.id);

  return {
    userId: sessionUser.id,
    role: sessionUser.role,
    roles: sessionUser.roles,
    managedClubSlugs,
  };
}

/**
 * 可全局管理社团内容的管理员（无需 club_admin 绑定）。
 * business_admin 只有审核与强制下线权限，不能进入社团侧 CRUD 链路。
 */
export function isPlatformAdminRole(actor: ClubRoleCarrier | UserRole) {
  return (
    hasRole(actor, "super_admin") ||
    hasRole(actor, "temporary_admin")
  );
}

/** 可审核社团内容的后台角色。 */
export function isClubContentReviewerRole(
  actor: ClubRoleCarrier | UserRole,
) {
  return isPlatformAdminRole(actor) || hasRole(actor, "business_admin");
}

/** 判断当前 actor 是否是某社团的管理员（含平台管理员） */
export function isClubManager(actor: ClubPermissionActor, clubSlug: string) {
  if (isPlatformAdminRole(actor)) return true;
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
export function assertCanReviewClubContent(actor: ClubRoleCarrier) {
  if (!isClubContentReviewerRole(actor)) {
    throw new ClubForbiddenError("当前角色无权审核社团内容。");
  }
}

/** 归档会结束内容生命周期，仅全局社团内容管理员可执行。 */
export function assertCanArchiveClubContent(actor: ClubRoleCarrier) {
  if (!isPlatformAdminRole(actor)) {
    throw new ClubForbiddenError("当前角色无权归档社团内容。");
  }
}

/**
 * 断言：可以绑定/解绑社团管理员。
 * 仅 super_admin / temporary_admin 有权限（含次要角色）；business_admin 只能审核，不能管理绑定关系。
 */
export function assertCanManageClubAdmins(actor: ClubRoleCarrier) {
  if (!hasRole(actor, "super_admin") && !hasRole(actor, "temporary_admin")) {
    throw new ClubForbiddenError("当前角色无权管理社团管理员。");
  }
}

/**
 * 断言：可以编辑指定内容。
 * 校验顺序：
 *   1. 内容所属社团与路径 slug 一致（防路径篡改）
 *   2. 当前用户是该社团管理员（无权限 → 403 ClubForbiddenError）
 *   3. 内容状态允许编辑（放在权限检查之后，避免向无权限用户泄露状态；
 *      用户已具备管理权限时，状态不可编辑属于资源状态冲突而非权限问题，
 *      需抛出 409 ClubStatusConflictError，而不是 403 ClubForbiddenError，
 *      否则会掩盖 Repository 层同类冲突的语义并与接口文档约定的 409 不一致）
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
    throw new ClubStatusConflictError("当前状态不可编辑。");
  }
}
