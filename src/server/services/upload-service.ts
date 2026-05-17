import {
  assertUploadAllowedForScope,
  MAX_FILES_PER_REQUEST,
  MAX_TOTAL_SIZE_BYTES,
} from "@/lib/storage/upload-policy";
import {
  assertFileContentMatchesExtension,
  resolveMimeTypeFromBytes,
} from "@/lib/storage/file-security";
import { saveUploadedFile } from "@/lib/storage/storage-driver";
import type { UploadScope, UploadedFileMeta } from "@/lib/storage/types";

interface UploadFilesInput {
  files: File[];
  scope: UploadScope;
  competitionId?: string;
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
    const bytes = new Uint8Array(await file.arrayBuffer());
    assertFileContentMatchesExtension(file.name, bytes);
    const trustedMimeType = resolveMimeTypeFromBytes(file.name, bytes);

    const saved = await saveUploadedFile({
      file,
      scope: input.scope,
      competitionId: input.competitionId,
      mimeType: trustedMimeType,
    });
    results.push(saved);
  }
  return results;
}
