import { NextResponse } from "next/server";
import { z } from "zod";

import { isMissingRelationError } from "@/lib/db/errors";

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
  if (error instanceof z.ZodError) return 422;
  if (error instanceof SyntaxError) return 400;
  return null;
}

function formatZodIssueMessage(error: z.ZodError) {
  const issue = error.issues[0];
  if (!issue) return "参数校验失败。";
  const field = issue.path.length > 0 ? issue.path.join(".") : "";
  return field ? `${field}：${issue.message}` : issue.message;
}

/** 与 mapClubErrorToStatus 配套使用，生成给前端展示的错误信息。 */
export function getClubErrorMessage(error: unknown, fallback: string): string {
  if (
    error instanceof ClubForbiddenError ||
    error instanceof ClubNotFoundError ||
    error instanceof ClubStatusConflictError ||
    error instanceof ClubValidationError
  ) {
    return error.message;
  }
  if (error instanceof z.ZodError) {
    return formatZodIssueMessage(error);
  }
  if (error instanceof SyntaxError) {
    return "请求体格式不正确。";
  }
  return fallback;
}

/** 社团 API 路由统一错误响应：映射状态码 + 友好中文 message。 */
export function clubApiErrorResponse(error: unknown, fallback: string) {
  const status = mapClubErrorToStatus(error);
  if (status) {
    return NextResponse.json(
      { message: getClubErrorMessage(error, fallback) },
      { status },
    );
  }
  if (isMissingRelationError(error)) {
    return NextResponse.json(
      { message: "社团功能尚未就绪，请联系管理员执行数据库迁移。" },
      { status: 503 },
    );
  }
  return NextResponse.json({ message: fallback }, { status: 500 });
}

export function createClubErrorHandler(fallbackMessage: string) {
  return (error: unknown) => clubApiErrorResponse(error, fallbackMessage);
}
