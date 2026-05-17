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
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const SIMPLE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function sanitizeRichTextHtml(raw: string) {
  const normalized = raw.trim();
  if (!normalized) return "";

  return sanitize(normalized, {
    allowedTags: ALLOWED_RICH_TEXT_TAGS,
    allowedAttributes: {
      a: ["href", "title"],
    },
    allowedSchemes: ALLOWED_RICH_TEXT_SCHEMES,
    allowedSchemesAppliedToAttributes: ["href"],
    allowProtocolRelative: false,
    enforceHtmlBoundary: true,
    disallowedTagsMode: "discard",
    nonTextTags: ["script", "style", "textarea", "option", "noscript", "iframe"],
    exclusiveFilter(frame) {
      return frame.tag === "a" && !frame.attribs.href;
    },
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
  if (!trimmed || CONTROL_CHAR_PATTERN.test(trimmed)) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.replace(":", "").toLowerCase();
    if (!ALLOWED_RICH_TEXT_SCHEMES.includes(protocol)) {
      return null;
    }

    if (parsed.username || parsed.password) {
      return null;
    }

    if (protocol === "mailto") {
      const address = decodeURIComponent(parsed.pathname).trim().toLowerCase();
      if (!address || !SIMPLE_EMAIL_PATTERN.test(address)) {
        return null;
      }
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
