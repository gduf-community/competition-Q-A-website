import { readBoundedBody } from "@/lib/security/bounded-body";
import { NextResponse } from "next/server";
import { z } from "zod";
import { isMissingRelationError } from "@/lib/db/errors";
import { ClubValidationError, ClubStatusConflictError, mapClubErrorToStatus, getClubErrorMessage } from "@/server/errors/club-errors";

/** 写入口在鉴权后读取 JSON；按实际流字节限制，不能信任 Content-Length。 */
export async function readBoundedJson(request: Request): Promise<unknown> {
  const bytes = await readBoundedBody(request, 1024 * 1024);
  if (bytes === "REQUEST_ABORTED") throw new ClubValidationError("请求已中断，请重试。", bytes, 408);
  if (bytes === "BODY_LIMIT") throw new ClubValidationError("请求体过大，最多允许 1 MiB。", bytes, 413);
  const invalidBody = () => new ClubValidationError("请求体格式不正确。", "INVALID_INPUT", 400);
  if (bytes === "BODY_READ_FAILED") throw invalidBody();
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw invalidBody();
  }
}

/** 社团 API 路由统一错误响应：映射状态码 + 友好中文 message。 */
export function clubApiErrorResponse(error: unknown, fallback: string) {
  const status = mapClubErrorToStatus(error);
  if (status) {
    return NextResponse.json(
      { message: getClubErrorMessage(error, fallback), ...(error instanceof ClubValidationError ? { code: error.code, field: error.field } : error instanceof ClubStatusConflictError ? { code: error.code } : error instanceof z.ZodError ? { code: "INVALID_INPUT", field: error.issues[0]?.path[0] } : {}) },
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
