import sanitize from "sanitize-html";

const ALLOWED_RICH_TEXT_TAGS = [
  "p",
  "br",
  "div",
  "span",
  "strong",
  "em",
  "u",
  "s",
  "del",
  "ul",
  "ol",
  "li",
  "blockquote",
  "code",
  "pre",
  "a",
];

const ALLOWED_RICH_TEXT_SCHEMES = ["http", "https", "mailto"];

export function sanitizeRichTextHtml(raw: string) {
  const normalized = raw.trim();
  if (!normalized) return "";

  return sanitize(normalized, {
    allowedTags: ALLOWED_RICH_TEXT_TAGS,
    allowedAttributes: {
      a: ["href", "title", "target", "rel"],
    },
    allowedSchemes: ALLOWED_RICH_TEXT_SCHEMES,
    allowedSchemesAppliedToAttributes: ["href"],
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    nonTextTags: ["script", "style", "textarea", "option", "noscript", "iframe"],
    transformTags: {
      a: sanitize.simpleTransform(
        "a",
        {
          target: "_blank",
          rel: "noopener noreferrer",
        },
        true,
      ),
    },
  });
}

export function sanitizeRichTextHref(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  if (trimmed.toLowerCase().startsWith("mailto:")) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_RICH_TEXT_SCHEMES.includes(parsed.protocol.replace(":", ""))) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractPlainTextFromHtml(raw: string) {
  return raw
    .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
