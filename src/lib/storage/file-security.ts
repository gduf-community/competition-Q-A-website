import { getFileExtension } from "@/lib/storage/upload-policy";

type FileSignatureKind =
  | "pdf"
  | "png"
  | "jpeg"
  | "webp"
  | "zip"
  | "rar"
  | "seven_zip"
  | "ole";

const MIME_BY_EXTENSION: Record<string, string> = {
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".zip": "application/zip",
  ".rar": "application/vnd.rar",
  ".7z": "application/x-7z-compressed",
};

const EXPECTED_SIGNATURES_BY_EXTENSION: Record<string, FileSignatureKind[]> = {
  ".pdf": ["pdf"],
  ".png": ["png"],
  ".jpg": ["jpeg"],
  ".jpeg": ["jpeg"],
  ".webp": ["webp"],
  ".doc": ["ole"],
  ".xls": ["ole"],
  ".ppt": ["ole"],
  ".docx": ["zip"],
  ".xlsx": ["zip"],
  ".pptx": ["zip"],
  ".zip": ["zip"],
  ".rar": ["rar"],
  ".7z": ["seven_zip"],
};

function startsWithBytes(bytes: Uint8Array, prefix: number[]) {
  if (bytes.length < prefix.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[i] !== prefix[i]) {
      return false;
    }
  }
  return true;
}

export function detectFileSignatureKind(bytes: Uint8Array): FileSignatureKind | null {
  if (startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46])) return "pdf";
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (
    bytes.length >= 12 &&
    startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp";
  }
  if (
    startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) ||
    startsWithBytes(bytes, [0x50, 0x4b, 0x05, 0x06]) ||
    startsWithBytes(bytes, [0x50, 0x4b, 0x07, 0x08])
  ) {
    return "zip";
  }
  if (
    startsWithBytes(bytes, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]) ||
    startsWithBytes(bytes, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00])
  ) {
    return "rar";
  }
  if (startsWithBytes(bytes, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return "seven_zip";
  if (startsWithBytes(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "ole";
  return null;
}

export function assertFileContentMatchesExtension(
  fileName: string,
  bytes: Uint8Array,
) {
  const ext = getFileExtension(fileName);
  const expected = EXPECTED_SIGNATURES_BY_EXTENSION[ext];
  if (!expected || expected.length === 0) {
    return;
  }

  const detected = detectFileSignatureKind(bytes);
  if (!detected || !expected.includes(detected)) {
    throw new Error(`File content does not match extension "${ext || "unknown"}".`);
  }
}

export function resolveMimeTypeFromBytes(
  fileName: string,
  bytes: Uint8Array,
) {
  const ext = getFileExtension(fileName);
  const fallbackByExt = MIME_BY_EXTENSION[ext] ?? "application/octet-stream";
  const detected = detectFileSignatureKind(bytes);

  if (!detected) {
    return fallbackByExt;
  }

  if (detected === "pdf") return "application/pdf";
  if (detected === "png") return "image/png";
  if (detected === "jpeg") return "image/jpeg";
  if (detected === "webp") return "image/webp";
  if (detected === "zip") {
    if (ext === ".docx") return MIME_BY_EXTENSION[".docx"];
    if (ext === ".xlsx") return MIME_BY_EXTENSION[".xlsx"];
    if (ext === ".pptx") return MIME_BY_EXTENSION[".pptx"];
    return "application/zip";
  }
  if (detected === "rar") return "application/vnd.rar";
  if (detected === "seven_zip") return "application/x-7z-compressed";
  if (detected === "ole") {
    if (ext === ".doc") return MIME_BY_EXTENSION[".doc"];
    if (ext === ".xls") return MIME_BY_EXTENSION[".xls"];
    if (ext === ".ppt") return MIME_BY_EXTENSION[".ppt"];
    return "application/x-ole-storage";
  }

  return fallbackByExt;
}
