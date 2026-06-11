import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  users,
  questions,
  competitionNotices,
  eventLogs,
  accessLog,
} from "@/lib/db/schema";
import type { SessionUser } from "@/lib/auth/session";

// ============================================================
// 搜索目标配置
// ============================================================

export interface FuzzyFieldConfig {
  field: string;
  permission: string;
  sensitive: boolean;
  minLength?: number;
}

export interface ExactFieldConfig {
  field: string;
  mode: string;
  permission: string;
}

export interface SearchTargetConfig {
  table: string;
  label: string;
  allowedRoles: string[];
  basePermissions: string[];
  selectFields: string[];
  fuzzyFields: FuzzyFieldConfig[];
  exactFields: ExactFieldConfig[];
  filterableFields: string[];
  forbiddenFields: string[];
  defaultOrderBy: string;
}

// 权限 → 角色解析
function resolveRole(permission: string): (user: SessionUser) => boolean {
  switch (permission) {
    // 用户搜索权限
    case "user.search.basic":
      return (u) =>
        ["super_admin", "temporary_admin", "security_admin", "business_admin", "competition_admin"].includes(u.role);
    case "user.search.email_exact":
    case "user.search.phone_exact":
      return (u) =>
        ["super_admin", "temporary_admin", "security_admin"].includes(u.role);
    case "user.search.email_fuzzy":
    case "user.search.phone_fuzzy":
      return (u) =>
        ["super_admin", "temporary_admin"].includes(u.role);
    // 字段查看权限
    case "user.view.email_masked":
    case "user.view.phone_masked":
      return (u) =>
        ["super_admin", "temporary_admin", "security_admin", "business_admin", "competition_admin"].includes(u.role);
    case "user.view.email_plain":
    case "user.view.phone_plain":
      return (u) =>
        ["super_admin", "temporary_admin"].includes(u.role);
    // 搜索日志
    case "admin_search_logs.view":
      return (u) =>
        ["super_admin", "temporary_admin", "security_admin"].includes(u.role);
    // 公告搜索
    case "notice.search":
      return (u) =>
        ["super_admin", "temporary_admin", "business_admin", "competition_admin", "security_admin"].includes(u.role);
    // 问答搜索
    case "question.search":
      return (u) =>
        ["super_admin", "temporary_admin", "business_admin", "competition_admin", "security_admin"].includes(u.role);
    // 事件日志搜索
    case "event_log.search":
      return (u) =>
        ["super_admin", "temporary_admin", "security_admin"].includes(u.role);
    default:
      return () => false;
  }
}

export function hasPermission(
  user: SessionUser,
  permission: string,
): boolean {
  return resolveRole(permission)(user);
}

// ============================================================
// 搜索目标配置定义
// ============================================================

export const adminSearchConfig: Record<string, SearchTargetConfig> = {
  users: {
    table: "user",
    label: "用户",
    allowedRoles: ["super_admin", "temporary_admin", "security_admin", "business_admin", "competition_admin"],
    basePermissions: ["user.search.basic"],
    selectFields: [
      "id",
      "name",
      "email",
      "phone",
      "student_no",
      "college",
      "major",
      "grade",
      "status",
      "created_at",
      "updated_at",
    ],
    fuzzyFields: [
      { field: "name", permission: "user.search.basic", sensitive: false },
      { field: "email", permission: "user.search.email_fuzzy", sensitive: true, minLength: 6 },
      { field: "phone", permission: "user.search.phone_fuzzy", sensitive: true, minLength: 7 },
      { field: "student_no", permission: "user.search.basic", sensitive: false },
    ],
    exactFields: [
      { field: "email", mode: "email_exact", permission: "user.search.email_exact" },
      { field: "phone", mode: "phone_exact", permission: "user.search.phone_exact" },
      { field: "id", mode: "id_exact", permission: "user.search.basic" },
    ],
    filterableFields: ["status"],
    forbiddenFields: ["password_hash", "email_hash", "email_ciphertext", "phone_hash", "phone_ciphertext", "student_no_hash", "student_no_ciphertext"],
    defaultOrderBy: "created_at DESC",
  },

  questions: {
    table: "question",
    label: "问答",
    allowedRoles: ["super_admin", "temporary_admin", "business_admin", "competition_admin", "security_admin"],
    basePermissions: ["question.search"],
    selectFields: [
      "id",
      "title",
      "status",
      "answer_count",
      "created_at",
      "updated_at",
    ],
    fuzzyFields: [
      { field: "title", permission: "question.search", sensitive: false },
      { field: "body", permission: "question.search", sensitive: false },
    ],
    exactFields: [
      { field: "id", mode: "id_exact", permission: "question.search" },
    ],
    filterableFields: ["status", "competition_id"],
    forbiddenFields: [],
    defaultOrderBy: "created_at DESC",
  },

  notices: {
    table: "competition_notice",
    label: "公告",
    allowedRoles: ["super_admin", "temporary_admin", "business_admin", "competition_admin", "security_admin"],
    basePermissions: ["notice.search"],
    selectFields: [
      "id",
      "title",
      "status",
      "priority",
      "created_at",
      "updated_at",
    ],
    fuzzyFields: [
      { field: "title", permission: "notice.search", sensitive: false },
      { field: "content", permission: "notice.search", sensitive: false },
    ],
    exactFields: [
      { field: "id", mode: "id_exact", permission: "notice.search" },
    ],
    filterableFields: ["status", "priority", "competition_id"],
    forbiddenFields: [],
    defaultOrderBy: "created_at DESC",
  },

  events: {
    table: "event_log",
    label: "操作日志",
    allowedRoles: ["super_admin", "temporary_admin", "security_admin"],
    basePermissions: ["event_log.search"],
    selectFields: [
      "id",
      "event_type",
      "target_type",
      "target_id",
      "source_page",
      "user_id",
      "created_at",
    ],
    fuzzyFields: [
      { field: "event_type", permission: "event_log.search", sensitive: false },
      { field: "target_type", permission: "event_log.search", sensitive: false },
    ],
    exactFields: [
      { field: "id", mode: "id_exact", permission: "event_log.search" },
    ],
    filterableFields: ["event_type", "user_id"],
    forbiddenFields: [],
    defaultOrderBy: "created_at DESC",
  },
};

export function assertAllowedTarget(target: string): SearchTargetConfig {
  const config = adminSearchConfig[target];
  if (!config) {
    throw new Error(`无效的搜索目标: ${target}`);
  }
  return config;
}

export function assertTargetAccess(
  config: SearchTargetConfig,
  user: SessionUser,
): void {
  const hasAccess = config.allowedRoles.some((role) => user.role === role || user.roles?.includes(role as any));
  if (!hasAccess) {
    // 再检查全能角色
    if (!["super_admin", "temporary_admin"].includes(user.role)) {
      throw new Error("无权访问该搜索目标");
    }
  }
}

export function checkFuzzyFieldPermission(
  config: SearchTargetConfig,
  user: SessionUser,
): { field: string; dbColumn: string }[] {
  return config.fuzzyFields
    .filter((ff) => hasPermission(user, ff.permission))
    .map((ff) => ({
      field: ff.field,
      dbColumn: ff.field,
    }));
}

export function checkExactFieldPermission(
  config: SearchTargetConfig,
  user: SessionUser,
  mode: string,
): { field: string; dbColumn: string } | null {
  const exactField = config.exactFields.find((ef) => ef.mode === mode);
  if (!exactField) return null;
  if (!hasPermission(user, exactField.permission)) return null;
  return { field: exactField.field, dbColumn: exactField.field };
}

export function canViewFieldPlain(
  user: SessionUser,
  field: string,
): boolean {
  if (field === "email") return hasPermission(user, "user.view.email_plain");
  if (field === "phone") return hasPermission(user, "user.view.phone_plain");
  return false;
}

export function canViewFieldMasked(
  user: SessionUser,
  field: string,
): boolean {
  if (field === "email") return hasPermission(user, "user.view.email_masked");
  if (field === "phone") return hasPermission(user, "user.view.phone_masked");
  return true; // 非敏感字段总是可见
}

export function getFuzzyMinLength(
  config: SearchTargetConfig,
  field: string,
): number {
  const ff = config.fuzzyFields.find((f) => f.field === field);
  return ff?.minLength ?? 0;
}
