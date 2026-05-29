interface SanitizePlainTextOptions {
  allowNewline?: boolean;
  neutralizeHtmlBrackets?: boolean;
  trim?: boolean;
  maxLength?: number;
}

const DEFAULT_OPTIONS: Required<SanitizePlainTextOptions> = {
  allowNewline: true,
  neutralizeHtmlBrackets: true,
  trim: true,
  maxLength: Number.MAX_SAFE_INTEGER,
};

function normalizeBaseText(input: string, allowNewline: boolean) {
  let next = input
    .replace(/\r\n/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "");

  if (!allowNewline) {
    next = next.replace(/\s+/g, " ");
  } else {
    next = next.replace(/\n{3,}/g, "\n\n");
  }

  return next;
}

export function sanitizePlainText(
  input: string,
  options: SanitizePlainTextOptions = {},
) {
  const merged = { ...DEFAULT_OPTIONS, ...options };
  let next = normalizeBaseText(input, merged.allowNewline);

  if (merged.trim) {
    next = next.trim();
  }

  if (merged.neutralizeHtmlBrackets) {
    next = next.replace(/</g, "＜").replace(/>/g, "＞");
  }

  if (next.length > merged.maxLength) {
    next = next.slice(0, merged.maxLength);
  }

  return next;
}

interface SanitizeOptionalTextOptions extends SanitizePlainTextOptions {
  emptyToNull?: boolean;
}

export function sanitizeOptionalText(
  input: string | null | undefined,
  options: SanitizeOptionalTextOptions = {},
) {
  if (input === undefined || input === null) {
    return input;
  }

  const next = sanitizePlainText(input, options);
  if (options.emptyToNull && next.length === 0) {
    return null;
  }
  return next;
}

export function sanitizeTextArray(
  input: string[] | undefined,
  options: SanitizePlainTextOptions = {},
) {
  if (!input) return input;
  return input
    .map((item) => sanitizePlainText(item, options))
    .filter((item) => item.length > 0);
}
