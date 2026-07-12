/**
 * 社团模块专用错误类型。
 *
 * Repository / permission 层统一抛出以下几种类型化错误，
 * API 路由层通过 `instanceof` 判断并映射为对应 HTTP 状态码，
 * 避免脆弱的错误信息字符串匹配。
 */

export class ClubForbiddenError extends Error {
  constructor(message = "无权执行该操作。") {
    super(message);
    this.name = "ClubForbiddenError";
  }
}

export class ClubNotFoundError extends Error {
  constructor(message = "资源不存在。") {
    super(message);
    this.name = "ClubNotFoundError";
  }
}

export class ClubStatusConflictError extends Error {
  constructor(message = "内容状态已变更，请刷新后重试。") {
    super(message);
    this.name = "ClubStatusConflictError";
  }
}

export class ClubValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClubValidationError";
  }
}

export function mapClubErrorToStatus(error: unknown): number | null {
  if (error instanceof ClubForbiddenError) return 403;
  if (error instanceof ClubNotFoundError) return 404;
  if (error instanceof ClubStatusConflictError) return 409;
  if (error instanceof ClubValidationError) return 422;
  return null;
}
