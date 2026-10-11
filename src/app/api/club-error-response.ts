import { NextResponse } from "next/server";
import { z } from "zod";
import { isMissingRelationError } from "@/lib/db/errors";
import { ClubValidationError, ClubStatusConflictError, mapClubErrorToStatus, getClubErrorMessage } from "@/server/errors/club-errors";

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
