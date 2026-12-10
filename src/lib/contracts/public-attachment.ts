/**
 * Competition attachments may use any configured public uploads namespace or
 * a legacy competition/ prefix. Namespace validation remains authoritative in
 * the storage driver; this contract only enforces competition ownership,
 * visibility shape and traversal safety.
 */
export function normalizePublicAttachmentStorageKey(
  rawStorageKey: string,
  competitionId: string,
): string | null {
  const key = rawStorageKey.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (
    !key ||
    key.includes("//") ||
    key.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    return null;
  }

  const namespaced = key.match(
    /^[A-Za-z0-9._-]+\/public\/competition\/([^/]+)\/([^/]+)$/,
  );
  if (namespaced) {
    return namespaced[1] === competitionId ? key : null;
  }

  const namespacedLegacy = key.match(
    /^[A-Za-z0-9._-]+\/competition\/([^/]+)\/([^/]+)$/,
  );
  if (namespacedLegacy) {
    return namespacedLegacy[1] === competitionId ? key : null;
  }

  // Older rows may contain the scope-relative key without the uploads/ prefix.
  const legacy = key.match(/^competition\/([^/]+)\/([^/]+)$/);
  if (legacy) {
    return legacy[1] === competitionId
      ? `uploads/competition/${legacy[1]}/${legacy[2]}`
      : null;
  }

  return null;
}
