import { readBoundedBody } from "@/lib/security/bounded-body";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";

export const APPLICATION_JSON_LIMIT = 1024 * 1024;

export async function readApplicationJson(request: Request, label = "报名", malformed?: "empty-object"): Promise<unknown> {
  return readLimitedJson(request, label, APPLICATION_JSON_LIMIT, malformed);
}

export async function readLimitedJson(request: Request, label: string, limit: number, malformed?: "empty-object"): Promise<unknown> {
  const max = limit === APPLICATION_JSON_LIMIT ? "1 MiB" : `${limit} 字节`;
  const bytes = await readBoundedBody(request, limit);
  if (bytes === "BODY_LIMIT") {
    return jsonWithPrivateNoStore({ code: bytes, message: label + "请求正文不能超过 " + max + "。" }, { status: 413 });
  }
  if (bytes === "REQUEST_ABORTED") {
    return jsonWithPrivateNoStore({ code: bytes, message: label + "请求已中断，请重试。" }, { status: 408 });
  }
  const unreadable = () => jsonWithPrivateNoStore({ code: "BODY_READ_FAILED", message: label + "请求正文读取失败，请重试。" }, { status: 400 });
  if (bytes === "BODY_READ_FAILED") return unreadable();
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return unreadable();
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    // Only withdrawal accepts an empty comment after a complete, UTF-8 body read.
    if (malformed === "empty-object" && error instanceof SyntaxError) return {};
    throw error;
  }
}
