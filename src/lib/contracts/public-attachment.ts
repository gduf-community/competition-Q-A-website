/**
 * Competition attachments may use the modern public uploads/ prefix or a
 * legacy competition/ prefix. The legacy form is kept as the driver's
 * 4-segment legacy key so local/S3 readers can use their legacy path.
 * Only competition-scope keys belonging to the requested competition pass.
 */
export function normalizePublicAttachmentStorageKey(
  rawStorageKey: string,
  competitionId: string,
): string | null {
  const key = rawStorageKey.trim().replace(/\\/g, "/").replace(/^\/+/, "");

  const modern = key.match(
    /^uploads\/public\/competition\/([^/]+)\/([^/]+)$/,
  );
  if (modern) {
    return modern[1] === competitionId ? key : null;
  }

  const legacy = key.match(/^(?:uploads\/)?competition\/([^/]+)\/([^/]+)$/);
  if (legacy) {
    return legacy[1] === competitionId
      ? `uploads/competition/${legacy[1]}/${legacy[2]}`
      : null;
  }

  return null;
}
