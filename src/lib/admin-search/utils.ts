import crypto from "crypto";

// ============================================================
// 搜索模式识别
// ============================================================

export type SearchMode =
  | "email_exact"
  | "phone_exact"
  | "id_exact"
  | "ip_exact"
  | "general_fuzzy";

export function detectSearchMode(keyword: string): SearchMode {
  const value = keyword.trim().toLowerCase();

  // 邮箱格式
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  if (isEmail) return "email_exact";

  // 手机号（中国大陆 11 位）
  const isPhone = /^1\d{10}$/.test(value);
  if (isPhone) return "phone_exact";

  // IP v4
  const isIp = /^(\d{1,3}\.){3}\d{1,3}$/.test(value);
  if (isIp) return "ip_exact";

  // UUID
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  if (isUuid) return "id_exact";

  // 纯数字
  const isId = /^\d+$/.test(value);
  if (isId) return "id_exact";

  return "general_fuzzy";
}

// ============================================================
// 反枚举检测
// ============================================================

/** 检查是否为邮箱域名探测（如 @qq.com、.com） */
export function isEmailDomainProbe(keyword: string): boolean {
  return /^@?[a-z0-9.-]+\.[a-z]{2,}$/i.test(keyword.trim());
}

/** 检查是否为纯域名搜索 */
export function isDomainOnlySearch(keyword: string): boolean {
  return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(keyword.trim());
}

// ============================================================
// 关键词哈希（用于搜索日志）
// ============================================================

const PEPPER = process.env.SEARCH_LOG_PEPPER ?? "admin-search-default-pepper";

export function hashKeyword(keyword: string): string {
  return crypto
    .createHash("sha256")
    .update(keyword.trim().toLowerCase() + PEPPER)
    .digest("hex");
}
