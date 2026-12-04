import { readUploadedFile, headUploadedFile } from "@/lib/storage/storage-driver";
import type { UploadedFileHead } from "@/lib/storage/types";
import { getSessionUser, type SessionUser } from "@/lib/auth/session";
import { canReadPrivateUserUploads, hasGlobalDashboardScope, hasRole, isSuperAdminRole } from "@/lib/auth/authorization";
import { parseUploadStorageKey, type ParsedUploadStorageKey } from "@/lib/storage/storage-key";
import { canUserDownloadRegistrationAttachment } from "@/server/repositories/application-repository";
import { assertCanEditCompetitionContent } from "@/server/permissions/competition-permissions";
import { getAssetReferences } from "@/server/services/public-asset-service";
import { canReviewHallPhotoKey } from "@/server/services/hall-of-fame-portrait-service";

/** One exhaustive policy for private objects, including legacy keys and unbound editor previews. */
async function canReadPrivateUpload(actor: SessionUser, key: ParsedUploadStorageKey): Promise<boolean> {
  if (!actor.id || actor.source !== "authjs" || !Number.isFinite(actor.sessionExpiresAt) ||
      !actor.sessionExpiresAt || actor.sessionExpiresAt <= Date.now()) return false;
  switch (key.scope) {
    case "avatar":
    case "experience_cover":
      return key.bucket.startsWith("user-") && key.bucket.length > 5 &&
        (key.bucket === `user-${actor.id}` || canReadPrivateUserUploads(actor));
    case "registration":
      return canUserDownloadRegistrationAttachment(actor, key.storageKey);
    case "hall_portrait":
      return key.bucket === `user-${actor.id}` ||
        (isSuperAdminRole(actor) && await canReviewHallPhotoKey(key.storageKey, key.bucket));
    case "award": {
      const references = await getAssetReferences(key.storageKey);
      return references.length > 0 && (references.some(row => row.owner === actor.id) ||
        hasGlobalDashboardScope(actor) ||
        (hasRole(actor, "competition_admin") && actor.scopedCompetitionIds.includes(key.bucket)));
    }
    case "club":
      return isSuperAdminRole(actor) || actor.scopedClubSlugs.includes(key.bucket);
    case "competition":
    case "notice":
      try { assertCanEditCompetitionContent(actor, key.bucket); return true; }
      catch { return false; }
    case "rich_text":
      // Only the resource-aware server adapter can consume raw HTML objects.
      return false;
    default: {
      const unsupported: never = key.scope;
      throw new Error(`Unsupported upload scope: ${unsupported}`);
    }
  }
}

/** Buffer inside the authorization boundary; never return bytes from an expired/revoked snapshot. */
export function readPrivateUploadService(storageKey: string): Promise<Buffer | null>;
export function readPrivateUploadService(storageKey: string, options: { head: true; signal?: AbortSignal }): Promise<UploadedFileHead | null>;
export async function readPrivateUploadService(storageKey: string, options?: { head: true; signal?: AbortSignal }): Promise<Buffer | UploadedFileHead | null> {
  const key = parseUploadStorageKey(storageKey);
  if (!key || key.storageKey !== storageKey) return null;
  const actor = await getSessionUser({ requireCurrentAuthorization: true });
  if (!await canReadPrivateUpload(actor, key)) return null;
  const bytes = options?.head ? await headUploadedFile(key.storageKey, options.signal) : await readUploadedFile(key.storageKey);
  // Revalidates the original request cookie, JWT expiry, session version and active assignments.
  const current = await getSessionUser({ requireCurrentAuthorization: true });
  if (current.id !== actor.id || !await canReadPrivateUpload(current, key) ||
      (current.sessionExpiresAt ?? 0) <= Date.now()) return null;
  return bytes;
}
