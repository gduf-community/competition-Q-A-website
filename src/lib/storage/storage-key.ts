import path from "node:path";

const STORAGE_KEY_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/;

export function sanitizeSegment(input: string) {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

// S3 writes and all ownership/read checks use the same configured namespace.
export function getS3ObjectPrefix() {
  return sanitizeSegment(process.env.S3_OBJECT_PREFIX?.trim() || "uploads");
}

const VALID_UPLOAD_SCOPES = [
  "registration",
  "notice",
  "competition",
  "avatar",
  "hall_portrait",
  "experience_cover",
  "award",
  "rich_text",
  "club",
] as const;

const PRIVATE_SCOPES = new Set<string>([
  "registration",
  "avatar",
  "hall_portrait",
  "experience_cover",
  "rich_text",
]);
const VALID_VISIBILITY = new Set(["public", "private"] as const);

export type UploadStorageScope = (typeof VALID_UPLOAD_SCOPES)[number];
export type UploadStorageVisibility = "public" | "private";

const VALID_UPLOAD_SCOPE_SET = new Set<UploadStorageScope>(VALID_UPLOAD_SCOPES);

export interface ParsedUploadStorageKey {
  storageKey: string;
  scope: UploadStorageScope;
  bucket: string;
  fileName: string;
  visibility: UploadStorageVisibility;
  isLegacy: boolean;
}

function isVisibility(value: string): value is UploadStorageVisibility {
  return VALID_VISIBILITY.has(value as UploadStorageVisibility);
}

export function resolveUploadVisibilityByScope(scope: UploadStorageScope): UploadStorageVisibility {
  return PRIVATE_SCOPES.has(scope) ? "private" : "public";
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
  if (!segments[0] || (segments[0] !== "uploads" && segments[0] !== getS3ObjectPrefix())) {
    return null;
  }

  let visibility: UploadStorageVisibility;
  let scope: string;
  let bucket: string;
  let fileName: string;
  let isLegacy = false;

  if (segments.length === 5 && isVisibility(segments[1])) {
    [, visibility, scope, bucket, fileName] = segments;
  } else if (segments.length === 4) {
    isLegacy = true;
    [, scope, bucket, fileName] = segments;
    if (!VALID_UPLOAD_SCOPE_SET.has(scope as UploadStorageScope)) {
      return null;
    }
    visibility = resolveUploadVisibilityByScope(scope as UploadStorageScope);
  } else {
    return null;
  }

  if (!VALID_UPLOAD_SCOPE_SET.has(scope as UploadStorageScope)) {
    return null;
  }
  if (scope === "hall_portrait" && (isLegacy || visibility !== "private")) {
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
    scope: scope as UploadStorageScope,
    bucket,
    fileName,
    visibility,
    isLegacy,
  };
}
