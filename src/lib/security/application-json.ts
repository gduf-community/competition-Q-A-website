import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";

export const APPLICATION_JSON_LIMIT = 1024 * 1024;

export async function readApplicationJson(request: Request): Promise<unknown> {
  const oversized = () => jsonWithPrivateNoStore({ code: "BODY_LIMIT", message: "报名请求正文不能超过 1 MiB。" }, { status: 413 });
  const declared = request.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > APPLICATION_JSON_LIMIT) {
    await request.body?.cancel().catch(() => undefined);
    return oversized();
  }
  const reader = request.body?.getReader();
  if (!reader) return JSON.parse("");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > APPLICATION_JSON_LIMIT) {
        await reader.cancel().catch(() => undefined);
        return oversized();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
}
