import busboy from "busboy";
import { mkdtemp, chmod, readFile, rm } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { MAX_FILES_PER_REQUEST, MAX_SINGLE_FILE_SIZE_BYTES, MAX_TOTAL_SIZE_BYTES } from "./upload-policy";
import type { UploadFile } from "./types";

export class MultipartUploadError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}
let busy = false;
export function acquireUploadSlot() {
  if (busy) throw new MultipartUploadError(503, "UPLOAD_BUSY");
  busy = true;
  let released = false;
  return () => { if (!released) { released = true; busy = false; } };
}
export function uploadTimeoutMs() {
  const value = Number(process.env.UPLOAD_TIMEOUT_SECONDS ?? "1200");
  if (!Number.isInteger(value) || value < 60 || value > 1800) throw new MultipartUploadError(503, "UPLOAD_CONFIGURATION");
  return value * 1000;
}
// The caller holds the single upload slot until storage and cleanup finish.
export async function parsePrivateMultipart(request: Request, signal: AbortSignal) {
  if (!request.body || !/^multipart\/form-data\s*;/i.test(request.headers.get("content-type") ?? "")) throw new MultipartUploadError(400, "INVALID_MULTIPART");
  for (const n of [MAX_FILES_PER_REQUEST, MAX_SINGLE_FILE_SIZE_BYTES, MAX_TOTAL_SIZE_BYTES]) {
    if (!Number.isSafeInteger(n) || n < 1) throw new MultipartUploadError(503, "UPLOAD_CONFIGURATION");
  }
  let directory: string;
  try { directory = await mkdtemp(path.join(tmpdir(), "competition-upload-")); }
  catch { throw new MultipartUploadError(503, "UPLOAD_TEMPORARY_STORAGE"); }
  const fields = new Map<string, string>();
  const files: UploadFile[] = [];
  const writers: Promise<void>[] = [];
  const controller = new AbortController();
  const combined = AbortSignal.any([signal, controller.signal]);
  let failure: unknown, bytes = 0, fileBytes = 0;
  const stop = (error: unknown) => { failure ??= error; queueMicrotask(() => controller.abort()); };
  const cleanup = () => rm(directory, { recursive: true, force: true });
  try {
    await chmod(directory, 0o700);
    const parser = busboy({ headers: { "content-type": request.headers.get("content-type")! }, defParamCharset: "utf8", limits: {
      files: MAX_FILES_PER_REQUEST, fileSize: MAX_SINGLE_FILE_SIZE_BYTES + 1,
      fields: 4, fieldSize: 1024, fieldNameSize: 32, parts: MAX_FILES_PER_REQUEST + 4, headerPairs: 32,
    } });
    const invalid = () => stop(new MultipartUploadError(413, "UPLOAD_LIMIT"));
    parser.on("filesLimit", invalid); parser.on("fieldsLimit", invalid); parser.on("partsLimit", invalid);
    parser.on("field", (name, value, info) => {
      if (!["scope", "competitionId", "clubSlug", "clubId"].includes(name) || fields.has(name) || info.nameTruncated || info.valueTruncated) {
        stop(new MultipartUploadError(400, "INVALID_MULTIPART")); return;
      }
      fields.set(name, value);
    });
    parser.on("file", (field, stream, info) => {
      if (field !== "files" || !info.filename || Buffer.byteLength(info.filename) > 255) {
        stream.resume(); stop(new MultipartUploadError(400, "INVALID_MULTIPART")); return;
      }
      // Never use a client-supplied filename as a filesystem path.
      const filePath = path.join(directory, String(files.length));
      const file: UploadFile = { name: info.filename, type: info.mimeType, size: 0,
        async arrayBuffer() { combined.throwIfAborted(); const b = await readFile(filePath, { signal: combined }); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; } };
      files.push(file);
      stream.on("limit", invalid);
      const counter = new Transform({ transform(chunk, _encoding, done) {
        file.size += chunk.length; fileBytes += chunk.length;
        if (file.size > MAX_SINGLE_FILE_SIZE_BYTES || fileBytes > MAX_TOTAL_SIZE_BYTES) done(new MultipartUploadError(413, "UPLOAD_LIMIT"));
        else done(null, chunk);
      } });
      writers.push(pipeline(stream, counter, createWriteStream(filePath, { flags: "wx", mode: 0o600 }), { signal: combined }).catch(stop));
    });
    const total = new Transform({ transform(chunk, _encoding, done) {
      bytes += chunk.length;
      if (bytes > MAX_TOTAL_SIZE_BYTES + 1024 * 1024) done(new MultipartUploadError(413, "UPLOAD_LIMIT"));
      else done(null, chunk);
    } });
    await pipeline(Readable.fromWeb(request.body as NodeReadableStream<Uint8Array>), total, parser, { signal: combined });
    await Promise.all(writers);
    if (failure) throw failure;
    combined.throwIfAborted();
    return { fields, files, cleanup };
  } catch (error) {
    controller.abort(); await Promise.all(writers); await cleanup();
    if (failure instanceof MultipartUploadError) throw failure;
    if (signal.aborted) throw new MultipartUploadError(408, "UPLOAD_ABORTED");
    if (error instanceof MultipartUploadError) throw error;
    const cause = failure ?? error;
    if (cause && typeof cause === "object" && "code" in cause && ["ENOSPC", "EDQUOT", "EACCES", "EROFS", "EIO", "EMFILE", "ENFILE"].includes(String(cause.code))) {
      throw new MultipartUploadError(503, "UPLOAD_TEMPORARY_STORAGE");
    }
    throw new MultipartUploadError(400, "INVALID_MULTIPART");
  }
}
