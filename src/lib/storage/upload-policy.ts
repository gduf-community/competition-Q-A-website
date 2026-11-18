import type { UploadScope } from "@/lib/storage/types";

const DEFAULT_ALLOWED_EXTENSIONS = [
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".zip",
  ".rar",
  ".7z",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
];

const DEFAULT_ALLOWED_EXTENSION_SET = new Set(DEFAULT_ALLOWED_EXTENSIONS);

const ALLOWED_EXTENSIONS_BY_SCOPE: Record<UploadScope, string[]> = {
  notice: [
    ".pdf",
    ".doc",
    ".docx",
    ".xls",
    ".xlsx",
    ".ppt",
    ".pptx",
    ".zip",
    ".rar",
    ".7z",
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
  ],
  competition: [
    ".pdf",
    ".doc",
    ".docx",
    ".xls",
    ".xlsx",
    ".ppt",
    ".pptx",
    ".zip",
    ".rar",
    ".7z",
    ".png",
    ".jpg",
    ".jpeg",
  ],
  avatar: [".png", ".jpg", ".jpeg"],
  hall_portrait: [".png", ".jpg", ".jpeg", ".webp"],
  experience_cover: [".png"],
  award: [".png", ".jpg", ".jpeg", ".webp"],
  rich_text: [".html"],
  club: [".png", ".jpg", ".jpeg", ".webp"],
};

export const MAX_SINGLE_FILE_SIZE_BYTES =
  Number(process.env.UPLOAD_MAX_FILE_MB ?? "20") * 1024 * 1024;
export const MAX_TOTAL_SIZE_BYTES =
  Number(process.env.UPLOAD_MAX_TOTAL_MB ?? "100") * 1024 * 1024;
export const MAX_FILES_PER_REQUEST = Math.max(
  1,
  Math.floor(Number(process.env.UPLOAD_MAX_FILES_PER_REQUEST ?? "10")),
);

export function getAllowedExtensions() {
  const fromEnv = process.env.UPLOAD_ALLOWED_EXTENSIONS;
  if (!fromEnv) {
    return DEFAULT_ALLOWED_EXTENSIONS;
  }

  const configured = fromEnv
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .map((item) => (item.startsWith(".") ? item : `.${item}`))
    .filter(Boolean);

  // Safety rail: env can only narrow to the built-in safe extension set.
  const normalized = configured.filter((ext) =>
    DEFAULT_ALLOWED_EXTENSION_SET.has(ext),
  );

  return normalized.length > 0 ? normalized : DEFAULT_ALLOWED_EXTENSIONS;
}

export function getFileExtension(name: string) {
  const index = name.lastIndexOf(".");
  if (index < 0) {
    return "";
  }
  return name.slice(index).toLowerCase();
}

export function assertUploadAllowed(name: string, sizeBytes: number) {
  if (sizeBytes <= 0) {
    throw new Error("Empty file is not allowed.");
  }

  if (sizeBytes > MAX_SINGLE_FILE_SIZE_BYTES) {
    throw new Error(
      `Single file exceeds limit (${Math.floor(MAX_SINGLE_FILE_SIZE_BYTES / 1024 / 1024)}MB).`,
    );
  }

  const ext = getFileExtension(name);
  const allowed = getAllowedExtensions();
  if (!allowed.includes(ext)) {
    throw new Error(`File type "${ext || "unknown"}" is not allowed.`);
  }
}

export function getAllowedExtensionsForScope(scope: UploadScope) {
  const allowedByScope = ALLOWED_EXTENSIONS_BY_SCOPE[scope] ?? [];
  const allowedByEnv = getAllowedExtensions();
  const envSet = new Set(allowedByEnv);
  return allowedByScope.filter((ext) => envSet.has(ext));
}

export const MAX_CLUB_FILE_SIZE_BYTES = 5 * 1024 * 1024;
export const MAX_HALL_PORTRAIT_BYTES = 5 * 1024 * 1024;

export function assertUploadAllowedForScope(
  scope: UploadScope,
  name: string,
  sizeBytes: number,
) {
  if (scope === "hall_portrait" && sizeBytes > MAX_HALL_PORTRAIT_BYTES) {
    throw new Error("Single file exceeds limit (5MB).");
  }
  if (scope === "club") {
    if (sizeBytes <= 0) {
      throw new Error("Empty file is not allowed.");
    }
    if (sizeBytes > MAX_CLUB_FILE_SIZE_BYTES) {
      throw new Error(
        `Single file exceeds limit (${Math.floor(MAX_CLUB_FILE_SIZE_BYTES / 1024 / 1024)}MB).`,
      );
    }
    const ext = getFileExtension(name);
    const allowedByScope = getAllowedExtensionsForScope(scope);
    if (!allowedByScope.includes(ext)) {
      throw new Error(`File type "${ext || "unknown"}" is not allowed for ${scope}.`);
    }
    return;
  }

  assertUploadAllowed(name, sizeBytes);

  const ext = getFileExtension(name);
  const allowedByScope = getAllowedExtensionsForScope(scope);
  if (!allowedByScope.includes(ext)) {
    throw new Error(`File type "${ext || "unknown"}" is not allowed for ${scope}.`);
  }
}
