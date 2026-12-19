import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";

export const APPLICATION_JSON_LIMIT = 1024 * 1024;

export async function readApplicationJson(request: Request, label = "报名"): Promise<unknown> {
  return readLimitedJson(request, label, APPLICATION_JSON_LIMIT);
}

export async function readLimitedJson(request: Request, label: string, limit: number): Promise<unknown> {
  const max = limit === APPLICATION_JSON_LIMIT ? "1 MiB" : `${limit} 字节`;
  const oversized = () => jsonWithPrivateNoStore({ code: "BODY_LIMIT", message: `${label}请求正文不能超过 ${max}。` }, { status: 413 });
  const aborted = () => jsonWithPrivateNoStore({ code: "REQUEST_ABORTED", message: `${label}请求已中断，请重试。` }, { status: 408 });
  if (request.signal.aborted) {
    void request.body?.cancel().catch(() => undefined);
    return aborted();
  }
  const declared = request.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > limit) {
    await request.body?.cancel().catch(() => undefined);
    return oversized();
  }
  const reader = request.body?.getReader();
  if (!reader) return JSON.parse("");
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  request.signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (request.signal.aborted) return aborted();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        return oversized();
      }
      chunks.push(value);
    }
  } catch (error) {
    if (request.signal.aborted) return aborted();
    throw error;
  } finally {
    request.signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
}
