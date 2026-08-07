import { readUploadedFile, saveUploadedFile } from "@/lib/storage/storage-driver";
import {
  extractPlainTextFromHtml,
  sanitizeRichTextHtml,
} from "@/lib/security/html-sanitize";

export type RichTextEntityType =
  | "notice"
  | "competition"
  | "experience_post"
  | "club"
  | "club_content";

interface ResolveRichTextContentInput {
  storageKey?: string | null;
  fallbackPlainText?: string | null;
}

interface StoreRichTextContentInput {
  entityType: RichTextEntityType;
  entityId: string;
  fieldName: string;
  html: string | null | undefined;
}

interface StoredRichTextContent {
  html: string;
  plainText: string;
  storageKey: string | null;
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildFallbackRichTextHtml(plainText: string | null | undefined) {
  const normalized = (plainText ?? "").trim();
  if (!normalized) return "";

  return normalized
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br />")}</p>`)
    .join("");
}

function buildRichTextBucket(entityType: RichTextEntityType, entityId: string) {
  return `${entityType}-${entityId}`;
}

export function normalizeRichTextContent(raw: string | null | undefined) {
  const html = sanitizeRichTextHtml(raw ?? "");
  return {
    html,
    plainText: extractPlainTextFromHtml(html),
  };
}

export async function storeRichTextContent(
  input: StoreRichTextContentInput,
): Promise<StoredRichTextContent> {
  const normalized = normalizeRichTextContent(input.html);
  if (!normalized.html) {
    return {
      html: "",
      plainText: "",
      storageKey: null,
    };
  }

  const file = new File([normalized.html], `${input.fieldName}.html`, {
    type: "text/html",
  });
  const saved = await saveUploadedFile({
    file,
    scope: "rich_text",
    competitionId: buildRichTextBucket(input.entityType, input.entityId),
    mimeType: "text/html; charset=utf-8",
  });

  return {
    html: normalized.html,
    plainText: normalized.plainText,
    storageKey: saved.storageKey,
  };
}

export async function resolveRichTextContent(
  input: ResolveRichTextContentInput,
) {
  if (input.storageKey) {
    try {
      const storedHtml = (await readUploadedFile(input.storageKey)).toString("utf8");
      const sanitized = sanitizeRichTextHtml(storedHtml);
      if (sanitized) {
        return sanitized;
      }
    } catch (error) {
      console.error("[rich-text] read failed:", error);
    }
  }

  const text = (input.fallbackPlainText ?? "").trim();
  if (!text) return "";

  if (/<[a-z][\s\S]*>/i.test(text)) {
    const sanitized = sanitizeRichTextHtml(text);
    if (sanitized) return sanitized;
  }

  return buildFallbackRichTextHtml(text);
}
