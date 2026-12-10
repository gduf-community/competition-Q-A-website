import type { SaveUploadedFileInput, UploadedFileMeta, UploadedFileHead } from "@/lib/storage/types";

import { readLocalFileByStorageKey, saveLocalFile, headLocalFile, readLocalFileWithMetadata } from "./local-storage";
import { readS3File, saveS3File, headS3File, readS3FileWithMetadata } from "./s3-storage";

export type StorageDriver = "local" | "s3";

function resolveStorageDriver(): StorageDriver {
  const raw = (process.env.UPLOAD_STORAGE_DRIVER ?? "local").trim().toLowerCase();
  if (raw === "local" || raw === "s3") {
    return raw;
  }
  throw new Error(`Unsupported UPLOAD_STORAGE_DRIVER: ${raw}`);
}

export async function readUploadedFile(storageKey: string, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  const driver = resolveStorageDriver();
  if (driver === "s3") {
    return readS3File(storageKey, signal);
  }
  return readLocalFileByStorageKey(storageKey);
}

export async function uploadedFileExists(storageKey: string): Promise<boolean> {
  try {
    await headUploadedFile(storageKey);
    return true;
  } catch {
    return false;
  }
}

export async function saveUploadedFile(
  input: SaveUploadedFileInput,
): Promise<UploadedFileMeta> {
  const driver = resolveStorageDriver();
  if (driver === "s3") {
    return saveS3File(input);
  }
  return saveLocalFile(input);
}

export async function headUploadedFile(storageKey: string, signal?: AbortSignal): Promise<UploadedFileHead> {
  signal?.throwIfAborted();
  const metadata = resolveStorageDriver() === "s3" ? await headS3File(storageKey, signal) : await headLocalFile(storageKey);
  signal?.throwIfAborted();
  return metadata;
}

export async function readUploadedFileWithMetadata(storageKey: string, signal?: AbortSignal, maxBytes?: number) {
  signal?.throwIfAborted();
  const result = resolveStorageDriver() === "s3" ? await readS3FileWithMetadata(storageKey, signal, maxBytes) : await readLocalFileWithMetadata(storageKey, signal, maxBytes);
  signal?.throwIfAborted();
  return result;
}
