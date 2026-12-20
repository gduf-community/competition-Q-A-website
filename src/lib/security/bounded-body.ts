/** Transport only. Callers own the byte limit, payload format and HTTP error contract. */
export async function readBoundedBody(request: Request, limit: number): Promise<Buffer<ArrayBuffer> | "BODY_LIMIT" | "REQUEST_ABORTED" | "BODY_READ_FAILED"> {
  const { body, signal } = request;
  const header = request.headers.get("content-length");
  const declared = header !== null && /^\d+$/.test(header) ? Number(header) : undefined;
  if (signal.aborted || (declared !== undefined && declared > limit)) {
    void body?.cancel().catch(() => undefined);
    return signal.aborted ? "REQUEST_ABORTED" : "BODY_LIMIT";
  }
  if (!body) return declared ? "BODY_READ_FAILED" : Buffer.alloc(0);
  if (body.locked || request.bodyUsed) return "BODY_READ_FAILED";

  const reader = body.getReader();
  // Upstream cancellation may never settle. A denial must still release the lock and return.
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  let data = Buffer.alloc(0);
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (signal.aborted) return "REQUEST_ABORTED";
      if (done) break;
      const next = size + value.byteLength;
      if (limit === 0 || next > limit) {
        cancel();
        return "BODY_LIMIT";
      }
      // Bound retained memory even for many tiny views of larger buffers.
      if (next > data.length) {
        const grown = Buffer.alloc(Math.min(limit, Math.max(next, data.length * 2, 1024)));
        data.copy(grown, 0, 0, size);
        data = grown;
      }
      data.set(value, size);
      size = next;
    }
  } catch {
    return signal.aborted ? "REQUEST_ABORTED" : "BODY_READ_FAILED";
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
  if (declared !== undefined && size !== declared) return "BODY_READ_FAILED";
  return data.subarray(0, size);
}
