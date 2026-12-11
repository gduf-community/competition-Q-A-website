import { readStorageBody } from "@/lib/storage/read-body";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, open, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { buildUploadPublicUrlFromKey } from "@/lib/storage/public-url";
import {
  parseUploadStorageKey,
  sanitizeSegment,
  resolveUploadVisibilityByScope,
  type UploadStorageScope,
} from "@/lib/storage/storage-key";
import type { SaveUploadedFileInput, UploadedFileMeta } from "@/lib/storage/types";
import { resolveMimeTypeFromBytes } from "./file-security";

export { sanitizeSegment } from "./storage-key";

export function sanitizeFileName(input: string) {
  const normalized = input.replace(/[\\/:*?"<>|]/g, "-").trim();
  const ext = path.extname(normalized).toLowerCase();
  const base = ext ? normalized.slice(0, -ext.length) : normalized;
  const asciiBase = base
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_.]+|[-_.]+$/g, "")
    .slice(0, 80);

  const safeBase = asciiBase.length > 0 ? asciiBase : "file";
  const safeExt = ext.replace(/[^a-z0-9.]/g, "");
  return `${safeBase}${safeExt}`;
}

function resolveUploadRootDir() {
  const fromEnv = process.env.UPLOAD_LOCAL_DIR?.trim();
  if (fromEnv) {
    return path.resolve(fromEnv);
  }
  return path.join(os.tmpdir(), "competition-qa-platform", "uploads");
}

export function buildLocalFilePublicUrl(storageKey: string) {
  return buildUploadPublicUrlFromKey(storageKey);
}

function assertPathWithinRoot(rootDir: string, absolutePath: string) {
  if (absolutePath === rootDir || absolutePath.startsWith(`${rootDir}${path.sep}`)) {
    return;
  }
  throw new Error("Invalid local storage path.");
}

export function resolveLocalFilePath(storageKey: string) {
  const parsedStorageKey = parseUploadStorageKey(storageKey);
  if (!parsedStorageKey || !parsedStorageKey.storageKey.startsWith("uploads/")) {
    throw new Error("Invalid local storage key.");
  }

  const rootDir = path.resolve(resolveUploadRootDir());
  const modernPath = path.resolve(
    rootDir,
    parsedStorageKey.visibility,
    parsedStorageKey.scope,
    parsedStorageKey.bucket,
    parsedStorageKey.fileName,
  );
  assertPathWithinRoot(rootDir, modernPath);

  if (!parsedStorageKey.isLegacy) {
    return modernPath;
  }

  const legacyPath = path.resolve(
    rootDir,
    parsedStorageKey.scope,
    parsedStorageKey.bucket,
    parsedStorageKey.fileName,
  );
  assertPathWithinRoot(rootDir, legacyPath);
  return legacyPath;
}

export async function readLocalFileByStorageKey(storageKey: string) {
  return readFile(resolveLocalFilePath(storageKey));
}

export async function headLocalFile(storageKey: string) {
  const file = await stat(resolveLocalFilePath(storageKey), { bigint: true });
  if (!file.isFile() || file.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Invalid stored file metadata.");
  return { sizeBytes: Number(file.size), mimeType: resolveMimeTypeFromBytes(storageKey, new Uint8Array()),
    etag: `${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`, lastModified: new Date(Number(file.mtimeMs)) };
}

export async function readLocalFileWithMetadata(storageKey: string, signal?: AbortSignal, maxBytes?: number) {
  signal?.throwIfAborted();
  const handle = await open(resolveLocalFilePath(storageKey), "r");
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || maxBytes !== undefined && before.size > BigInt(maxBytes)) throw new Error("Stored file exceeds read limit.");
    const file = await readStorageBody(handle.createReadStream({ autoClose: false, signal }), signal, maxBytes);
    const after = await handle.stat({ bigint: true });
    if (!after.isFile() || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw new Error("Stored object changed during read.");
    }
    return { file, metadata: { sizeBytes: file.length, mimeType: resolveMimeTypeFromBytes(storageKey, file),
      etag: `${after.ino}:${after.size}:${after.mtimeNs}:${after.ctimeNs}`, lastModified: new Date(Number(after.mtimeMs)) } };
  } finally { await handle.close(); }
}

export async function saveLocalFile(
  input: SaveUploadedFileInput,
): Promise<UploadedFileMeta> {
  const rootDir = resolveUploadRootDir();
  const visibility = resolveUploadVisibilityByScope(
    input.scope as UploadStorageScope,
  );
  const scopeDir = sanitizeSegment(input.scope);
  const bucketDir = input.competitionId
    ? sanitizeSegment(input.competitionId)
    : "common";
  const subDir = path.join(visibility, scopeDir, bucketDir);
  const targetDir = path.join(rootDir, subDir);
  await mkdir(targetDir, { recursive: true });

  const originalName = sanitizeFileName(input.file.name);
  const storedName = `${Date.now()}-${randomUUID()}-${originalName}`;
  const absolutePath = path.join(targetDir, storedName);
  input.signal?.throwIfAborted();
  const bytes = Buffer.from(await input.file.arrayBuffer());
  input.signal?.throwIfAborted();
  const handle = await open(absolutePath, "wx", 0o600);
  try {
    await handle.writeFile(bytes, { signal: input.signal });
    input.signal?.throwIfAborted();
    await handle.close();
  } catch (error) {
    try { await handle.close(); } finally { await rm(absolutePath, { force: true }); }
    throw error;
  }

  const storageKey = path.posix.join(
    "uploads",
    visibility,
    scopeDir,
    bucketDir,
    storedName,
  );

  return {
    originalName,
    storedName,
    storageKey,
    publicUrl: buildLocalFilePublicUrl(storageKey),
    sizeBytes: bytes.byteLength,
    mimeType: input.mimeType || input.file.type || "application/octet-stream",
  };
}
