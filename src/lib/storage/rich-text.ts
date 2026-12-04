import { parseUploadStorageKey } from "@/lib/storage/storage-key";
import { sanitizeSegment } from "@/lib/storage/local-storage";
import { readUploadedFile, saveUploadedFile } from "@/lib/storage/storage-driver";
import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured, isDemoDataEnabled } from "@/lib/db/config";
import { richTextAssetProjections } from "@/lib/db/schema";
import { normalizeUploadPublicUrl, normalizeUploadStorageKey } from "@/lib/storage/public-url";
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
  entityType: RichTextEntityType;
  entityId: string;
  storageKey?: string | null;
  fallbackPlainText?: string | null;
  requireStoredContent?: boolean;
}

interface StoreRichTextContentInput {
  entityType: RichTextEntityType;
  entityId: string;
  fieldName: string;
  html: string | null | undefined;
}

export interface StoredRichTextContent {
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

/** Each fresh object key has one immutable, sanitized image-reference projection. */
export async function indexRichTextAssets(contentStorageKey: string, html: string) {
  const imageKeys = [...new Set([...html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].map(match => {
    const value = match[1].replace(/&amp;/g, "&");
    return normalizeUploadStorageKey(normalizeUploadPublicUrl(value) ?? value);
  }).filter(key => Boolean(parseUploadStorageKey(key))))];
  await getDb().insert(richTextAssetProjections).values({ contentStorageKey, imageKeys }).onConflictDoNothing();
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

  // Publish only after the projection exists. A failed resource transaction leaves
  // an unused object/projection; neither grants access without its current DB row.
  if (isDatabaseConfigured() && !isDemoDataEnabled()) await indexRichTextAssets(saved.storageKey, normalized.html);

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
    const key = parseUploadStorageKey(input.storageKey);
    if (!key || key.scope !== "rich_text" || key.visibility !== "private" ||
        key.bucket !== sanitizeSegment(buildRichTextBucket(input.entityType, input.entityId))) {
      throw new Error("Rich text reference does not belong to this resource.");
    }
    try {
      const storedHtml = (await readUploadedFile(input.storageKey)).toString("utf8");
      const sanitized = sanitizeRichTextHtml(storedHtml);
      if (sanitized) {
        return sanitized;
      }
    } catch (error) {
      if (input.requireStoredContent) throw error;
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

// The driver has no delete/transaction API. Retain failed-write keys for operator reconciliation.
export function reportUnreferencedRichText(content: StoredRichTextContent | undefined) {
  if (content?.storageKey) console.error("[rich-text] uncommitted object", { storageKey: content.storageKey });
}
