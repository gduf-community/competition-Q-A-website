import type { Readable } from "node:stream";

/** Read at most the caller's byte budget; cancellation also destroys a stalled source. */
export async function readStorageBody(body: Readable, signal?: AbortSignal, maxBytes?: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  let complete = false;
  const abort = () => body.destroy(new DOMException("Stored file read aborted.", "AbortError"));
  try {
    if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) throw new Error("Invalid stored file read limit.");
    signal?.throwIfAborted();
    signal?.addEventListener("abort", abort, { once: true });
    for await (const chunk of body) {
      signal?.throwIfAborted();
      if (!(chunk instanceof Uint8Array)) throw new Error("Invalid stored file body.");
      size += chunk.byteLength;
      if (maxBytes !== undefined && size > maxBytes) throw new Error("Stored file exceeds read limit.");
      chunks.push(chunk);
    }
    signal?.throwIfAborted();
    const file = Buffer.concat(chunks, size);
    complete = true;
    return file;
  } finally {
    signal?.removeEventListener("abort", abort);
    if (!complete) body.destroy();
  }
}
