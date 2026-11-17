import { NextResponse } from "next/server";
import { z } from "zod";
import { isMissingRelationError } from "@/lib/db/errors";
import { ClubValidationError, ClubStatusConflictError, mapClubErrorToStatus, getClubErrorMessage } from "@/server/errors/club-errors";

/** 写入口在鉴权后读取 JSON；按实际流字节限制，不能信任 Content-Length。 */
export async function readBoundedJson(request: Request): Promise<unknown> {
  const invalidBody = () => new ClubValidationError("请求体格式不正确。", "INVALID_INPUT", 400);
  const aborted = () => new ClubValidationError("请求已中断，请重试。", "REQUEST_ABORTED", 408);
  if (request.signal.aborted) {
    void request.body?.cancel().catch(() => {});
    throw aborted();
  }
  if (!request.body) throw invalidBody();

  const reader = request.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  request.signal.addEventListener("abort", cancel, { once: true });
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (request.signal.aborted) throw aborted();
      if (done) break;
      size += value.byteLength;
      // 兼容现有 80,000 字符正文的 JSON Unicode 转义表示。
      if (size > 1024 * 1024) throw new ClubValidationError("请求体过大，最多允许 1 MiB。", "BODY_LIMIT", 413);
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    } catch {
      throw invalidBody();
    }
  } catch (error) {
    cancel();
    if (request.signal.aborted) throw aborted();
    throw error;
  } finally {
    request.signal.removeEventListener("abort", cancel);
    reader.releaseLock();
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
