import {
  assertUploadAllowedForScope,
  MAX_FILES_PER_REQUEST,
  MAX_TOTAL_SIZE_BYTES,
} from "@/lib/storage/upload-policy";
import {
  assertFileContentMatchesExtension,
  resolveMimeTypeFromBytes,
} from "@/lib/storage/file-security";
import { readUploadedFile, saveUploadedFile } from "@/lib/storage/storage-driver";
import sharp from "sharp";
import type { UploadScope, UploadedFileMeta, UploadFile } from "@/lib/storage/types";

interface UploadFilesInput {
  files: UploadFile[];
  scope: UploadScope;
  competitionId?: string;
  signal?: AbortSignal;
}

export async function uploadFilesService(
  input: UploadFilesInput,
): Promise<UploadedFileMeta[]> {
  if (input.files.length === 0) {
    throw new Error("No files uploaded.");
  }

  if (input.files.length > MAX_FILES_PER_REQUEST) {
    throw new Error(`Too many files in one request (max ${MAX_FILES_PER_REQUEST}).`);
  }

  const totalSize = input.files.reduce((sum, file) => sum + file.size, 0);
  if (totalSize > MAX_TOTAL_SIZE_BYTES) {
    throw new Error(
      `Total upload size exceeds limit (${Math.floor(MAX_TOTAL_SIZE_BYTES / 1024 / 1024)}MB).`,
    );
  }

  for (const file of input.files) {
    assertUploadAllowedForScope(input.scope, file.name, file.size);
  }

  const results: UploadedFileMeta[] = [];
  for (const file of input.files) {
    input.signal?.throwIfAborted();
    const bytes = new Uint8Array(await file.arrayBuffer());
    assertFileContentMatchesExtension(file.name, bytes);
    const trustedMimeType = resolveMimeTypeFromBytes(file.name, bytes);
    if (input.scope === "club") {
      // A signature alone does not prove the image can actually be decoded.
      await sharp(bytes, { limitInputPixels: 40_000_000 }).stats();
    }

    const saved = await saveUploadedFile({
      file,
      scope: input.scope,
      competitionId: input.competitionId,
      mimeType: trustedMimeType,
      signal: input.signal,
    });
    if (input.scope === "club") {
      try {
        const persisted = await readUploadedFile(saved.storageKey, input.signal);
        if (!persisted.equals(Buffer.from(bytes))) throw new Error("Uploaded image read-back mismatch.");
      } catch (error) {
        console.error("[club-upload] object verification failed");
        throw error;
      }
    }
    results.push(saved);
  }
  return results;
}
