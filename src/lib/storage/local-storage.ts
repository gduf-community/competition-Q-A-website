import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";

import type { SaveUploadedFileInput, UploadedFileMeta } from "@/lib/storage/types";
import { buildUploadPublicUrlFromKey } from "@/lib/storage/public-url";
import { parseUploadStorageKey } from "@/lib/storage/storage-key";

export function sanitizeSegment(input: string) {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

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
  if (process.env.NODE_ENV === "production") {
    console.warn(
      "[storage] UPLOAD_LOCAL_DIR is not set — using OS tmpdir. Uploaded files may be lost on restart.",
    );
    return path.join(os.tmpdir(), "competition-qa-platform", "uploads");
  }
  return path.join(process.cwd(), ".uploads");
}

export function buildLocalFilePublicUrl(storageKey: string) {
  return buildUploadPublicUrlFromKey(storageKey);
}

export function resolveLocalFilePath(storageKey: string) {
  const parsedStorageKey = parseUploadStorageKey(storageKey);
  if (!parsedStorageKey) {
    throw new Error("Invalid local storage key.");
  }

  const rootDir = path.resolve(resolveUploadRootDir());
  const absolutePath = path.resolve(
    rootDir,
    parsedStorageKey.scope,
    parsedStorageKey.bucket,
    parsedStorageKey.fileName,
  );

  if (absolutePath !== rootDir && !absolutePath.startsWith(`${rootDir}${path.sep}`)) {
    throw new Error("Invalid local storage path.");
  }

  return absolutePath;
}

export async function readLocalFileByStorageKey(storageKey: string) {
  return readFile(resolveLocalFilePath(storageKey));
}

export async function saveLocalFile(
  input: SaveUploadedFileInput,
): Promise<UploadedFileMeta> {
  const rootDir = resolveUploadRootDir();
  const scopeDir = sanitizeSegment(input.scope);
  const competitionDir = input.competitionId
    ? sanitizeSegment(input.competitionId)
    : "common";
  const subDir = path.join(scopeDir, competitionDir);
  const targetDir = path.join(rootDir, subDir);
  await mkdir(targetDir, { recursive: true });

  const originalName = sanitizeFileName(input.file.name);
  const storedName = `${Date.now()}-${randomUUID()}-${originalName}`;
  const absolutePath = path.join(targetDir, storedName);
  const bytes = Buffer.from(await input.file.arrayBuffer());
  await writeFile(absolutePath, bytes);

  const storageKey = path.posix.join(
    "uploads",
    scopeDir,
    competitionDir,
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
