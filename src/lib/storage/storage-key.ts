import path from "node:path";

const STORAGE_KEY_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/;

const VALID_UPLOAD_SCOPES = [
  "registration",
  "notice",
  "competition",
  "avatar",
  "experience_cover",
] as const;

export type UploadStorageScope = (typeof VALID_UPLOAD_SCOPES)[number];

const VALID_UPLOAD_SCOPE_SET = new Set<UploadStorageScope>(VALID_UPLOAD_SCOPES);

export interface ParsedUploadStorageKey {
  storageKey: string;
  scope: UploadStorageScope;
  bucket: string;
  fileName: string;
}

export function parseUploadStorageKey(
  rawStorageKey: string,
): ParsedUploadStorageKey | null {
  const normalizedSlashes = rawStorageKey.trim().replace(/\\/g, "/");
  if (!normalizedSlashes || normalizedSlashes.startsWith("/")) {
    return null;
  }

  const normalizedPath = path.posix.normalize(normalizedSlashes);
  if (normalizedPath !== normalizedSlashes) {
    return null;
  }

  const segments = normalizedSlashes.split("/");
  if (segments.length !== 4 || segments[0] !== "uploads") {
    return null;
  }

  const [, rawScope, bucket, fileName] = segments;
  if (!VALID_UPLOAD_SCOPE_SET.has(rawScope as UploadStorageScope)) {
    return null;
  }

  if (
    !STORAGE_KEY_SEGMENT_PATTERN.test(bucket) ||
    !STORAGE_KEY_SEGMENT_PATTERN.test(fileName)
  ) {
    return null;
  }

  return {
    storageKey: normalizedSlashes,
    scope: rawScope as UploadStorageScope,
    bucket,
    fileName,
  };
}
