import { withUploadTransport } from "@/lib/security/upload-transport";
import { parsePrivateMultipart, acquireUploadSlot, MultipartUploadError, uploadTimeoutMs } from "@/lib/storage/multipart-upload";
import { NextResponse } from "next/server";
import { withSecurityHeaders, secureResponse } from "@/lib/security/response-headers";
import { z } from "zod";

import { isContentManagerRole, isSuperAdminRole } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { reportEvent } from "@/lib/server/observability";
import {
  enforceRateLimit,
  RateLimitConfigurationError,
  RateLimitExceededError,
  resolveRateLimitClientKey,
} from "@/lib/security/rate-limit";
import { withApiGuard } from "@/lib/security/api-guard";
import { resolveClientIp } from "@/lib/security/security-event";
import { resolveMimeTypeFromBytes } from "@/lib/storage/file-security";
import { assertUploadAllowedForScope } from "@/lib/storage/upload-policy";
import { readUploadedFile, headUploadedFile } from "@/lib/storage/storage-driver";
import { normalizeUploadStorageKey } from "@/lib/storage/public-url";
import { parseUploadStorageKey } from "@/lib/storage/storage-key";
import { assertCanEditCompetitionContent } from "@/server/permissions/competition-permissions";
import { uploadFilesService } from "@/server/services/upload-service";
import { readPrivateUploadService } from "@/server/services/upload-download-service";
import { getPublicAssetVersion } from "@/server/services/public-asset-service";
import { enqueueHallPortraitPhotoRequest, HallPortraitError, uploadHallPortrait } from "@/server/services/hall-of-fame-portrait-service";
import { getShowcaseInvitationForUser } from "@/server/repositories/hall-of-fame-repository";
import { MAX_HALL_PORTRAIT_BYTES } from "@/lib/storage/upload-policy";

const scopeSchema = z.enum(["notice", "competition", "avatar", "club", "hall_portrait"]);
const storageKeySchema = z.string().trim().min(1).max(512);
const PUBLIC_DOWNLOAD_SCOPE_CANDIDATES = new Set([
  "notice",
  "competition",
  "award",
  "club",
]);
const ALWAYS_PRIVATE_SCOPES = new Set([
  "registration",
  "avatar",
  "hall_portrait",
  "experience_cover",
  "rich_text",
]);

function resolveUploadErrorCode(error: unknown) {
  if (!error || typeof error !== "object") {
    return null;
  }

  const record = error as { code?: unknown; name?: unknown };
  const code =
    typeof record.code === "string"
      ? record.code
      : typeof record.name === "string"
        ? record.name
        : null;

  return code ? code.trim() : null;
}

function isUploadNotFoundError(error: unknown) {
  const code = resolveUploadErrorCode(error);
  return code === "ENOENT" || code === "NoSuchKey" || code === "NotFound";
}

function logUploadError(operation: "GET" | "POST", error: unknown) {
  if (error instanceof z.ZodError) {
    console.error(`[uploads:${operation}] failed: invalid-request`);
    return;
  }

  if (error instanceof RateLimitExceededError) {
    console.error(`[uploads:${operation}] failed: rate-limited`);
    return;
  }

  if (isUploadNotFoundError(error)) {
    console.error(`[uploads:${operation}] failed: not-found`);
    return;
  }

  if (error instanceof Error) {
    const code = resolveUploadErrorCode(error);
    const errorLabel = code ?? error.name ?? "error";
    if (process.env.NODE_ENV === "production") {
      console.error(
        `[uploads:${operation}] failed: ${errorLabel}`,
      );
      return;
    }
    console.error(
      `[uploads:${operation}] failed: ${errorLabel} ${error.message}`,
    );
    return;
  }

  console.error(`[uploads:${operation}] failed: unknown-error`);
}

function getPublicDownloadScopes() {
  const candidateConflict = [...PUBLIC_DOWNLOAD_SCOPE_CANDIDATES].filter((item) =>
    ALWAYS_PRIVATE_SCOPES.has(item),
  );
  if (candidateConflict.length > 0) {
    throw new Error(
      `[uploads] Invalid public download candidate scopes: ${candidateConflict.join(", ")}`,
    );
  }

  const raw = process.env.UPLOAD_PUBLIC_DOWNLOAD_SCOPES;
  if (!raw) {
    return new Set<string>(["award", "club"]);
  }

  const configured = raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const allowed = configured.filter((item) =>
    PUBLIC_DOWNLOAD_SCOPE_CANDIDATES.has(item),
  );
  const ignored = configured.filter(
    (item) => !PUBLIC_DOWNLOAD_SCOPE_CANDIDATES.has(item),
  );

  if (ignored.length > 0) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        `[uploads] Unsupported UPLOAD_PUBLIC_DOWNLOAD_SCOPES values: ${ignored.join(", ")}`,
      );
    }
    console.warn(
      `[uploads] Ignored unsupported UPLOAD_PUBLIC_DOWNLOAD_SCOPES values: ${ignored.join(", ")}`,
    );
  }

  return new Set(allowed);
}

function isClientUploadErrorMessage(message: string) {
  return (
    message.includes("not allowed") ||
    message.includes("exceeds limit") ||
    message.includes("Too many files") ||
    message.includes("Empty file") ||
    message.includes("competitionId is required") ||
    message.includes("does not match extension")
  );
}

async function logUploadRejected(input: {
  request: Request;
  userId?: string | null;
  reason: string;
  detail?: string;
}) {
  const path = new URL(input.request.url).pathname;
  await reportEvent({
    userId: input.userId ?? null,
    eventType: "security.upload_rejected",
    targetType: "api",
    targetId: path,
    sourcePage: path,
    referrer: input.request.headers.get("referer"),
    metadata: {
      method: input.request.method,
      path,
      ip: resolveClientIp(input.request),
      userAgent: input.request.headers.get("user-agent"),
      reason: input.reason,
      detail: input.detail,
    },
  });
}

const PUBLIC_DOWNLOAD_SCOPES = getPublicDownloadScopes();

async function getUpload(request: Request) {
  try {
    const downloadRateLimitKey = resolveRateLimitClientKey(request);
    await enforceRateLimit({
      namespace: "api:uploads:get",
      key: downloadRateLimitKey,
      limit: 120,
      windowMs: 60_000,
      message: "下载请求过于频繁，请稍后再试。",
    });

    const { searchParams } = new URL(request.url);
    const rawStorageKey = storageKeySchema.parse(searchParams.get("key"));
    const storageKey = normalizeUploadStorageKey(rawStorageKey);
    const parsedStorageKey = parseUploadStorageKey(storageKey);
    if (!parsedStorageKey) {
      return NextResponse.json({ message: "Invalid file key." }, { status: 400 });
    }
    if (parsedStorageKey.storageKey !== storageKey) {
      return NextResponse.json({ message: "Invalid file key." }, { status: 400 });
    }

    const scope = parsedStorageKey.scope;
    const publicVersion = await getPublicAssetVersion(storageKey);
    const isPublicScope =
      !ALWAYS_PRIVATE_SCOPES.has(scope) && PUBLIC_DOWNLOAD_SCOPES.has(scope) &&
      Boolean(publicVersion);
    const sendFile = (file: Buffer) => {
      const fileName = parsedStorageKey.fileName;
      const mimeType = resolveMimeTypeFromBytes(fileName, new Uint8Array(file));
      const dispositionType = mimeType.startsWith("image/") ? "inline" : "attachment";

      return new NextResponse(new Uint8Array(file), {
        status: 200,
        ...withSecurityHeaders({ headers: {
          "Content-Type": mimeType,
          "Content-Disposition": `${dispositionType}; filename="${encodeURIComponent(fileName)}"`,
        } }, "privateNoStore"),
      });
    };
    const sendHead = (metadata: Awaited<ReturnType<typeof headUploadedFile>>) => new NextResponse(null, {
      headers: { "Content-Type": metadata.mimeType, "Content-Length": String(metadata.sizeBytes),
        "Content-Disposition": `${metadata.mimeType.startsWith("image/") ? "inline" : "attachment"}; filename="${encodeURIComponent(parsedStorageKey.fileName)}"` },
    });
    if (isPublicScope) {
      if (request.method === "HEAD") {
        const metadata = await headUploadedFile(storageKey, request.signal);
        if (publicVersion !== await getPublicAssetVersion(storageKey)) return NextResponse.json({ message: "File not found." }, { status: 404 });
        return sendHead(metadata);
      }
      const file = await readUploadedFile(parsedStorageKey.storageKey);
      if (publicVersion !== await getPublicAssetVersion(storageKey)) {
        return NextResponse.json({ message: "File not found." }, { status: 404 });
      }
      return sendFile(file);
    }
    const response = await withApiGuard(request, {
      scope: "api:uploads:get:private", auth: true, requireCurrentAuthorization: true,
      onError(error) {
        logUploadError("GET", error);
        return NextResponse.json({ message: "File unavailable." }, { status: isUploadNotFoundError(error) ? 404 : 503 });
      },
    }, async () => {
      if (request.method === "HEAD") {
        const metadata = await readPrivateUploadService(parsedStorageKey.storageKey, { head: true, signal: request.signal });
        return metadata ? sendHead(metadata) : NextResponse.json({ message: "Forbidden." }, { status: 403 });
      }
      const file = await readPrivateUploadService(parsedStorageKey.storageKey);
      return file ? sendFile(file) : NextResponse.json({ message: "Forbidden." }, { status: 403 });
    });
    return response;
  } catch (error) {
    if (error instanceof RateLimitExceededError) {
      return NextResponse.json(
        { message: error.message },
        {
          status: 429,
          headers: { "Retry-After": String(error.retryAfterSeconds) },
        },
      );
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json({ message: "Invalid file key." }, { status: 400 });
    }
    logUploadError("GET", error);
    return NextResponse.json({ message: "File unavailable." }, { status: isUploadNotFoundError(error) ? 404 : 503 });
  }
}

async function postUpload(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:uploads:post",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:uploads:post",
        limit: 12,
        windowMs: 60_000,
        message: "上传操作过于频繁，请稍后再试。",
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      let release: (() => void) | undefined;
      let cleanup: (() => Promise<void>) | undefined;
      let signal: AbortSignal | undefined;
      try {
        release = acquireUploadSlot();
        signal = AbortSignal.any([guardedRequest.signal, AbortSignal.timeout(uploadTimeoutMs())]);
        const parsed = await parsePrivateMultipart(guardedRequest, signal);
        cleanup = parsed.cleanup;
        const formData = parsed.fields;
        const scopeRaw = formData.get("scope");
        if (typeof scopeRaw !== "string" || scopeRaw.trim().length === 0) {
          await logUploadRejected({
            request: guardedRequest,
            userId: sessionUser.id,
            reason: "missing_scope",
          });
          return NextResponse.json({ message: "scope is required." }, { status: 400 });
        }

        const scope = scopeSchema.parse(scopeRaw.trim());
        const competitionIdRaw = formData.get("competitionId");
        const competitionId =
          typeof competitionIdRaw === "string" && competitionIdRaw.trim().length > 0
            ? competitionIdRaw.trim()
            : undefined;
        const clubSlugRaw = formData.get("clubSlug");
        const clubSlug =
          typeof clubSlugRaw === "string" && clubSlugRaw.trim().length > 0
            ? clubSlugRaw.trim()
            : undefined;
        // Legacy: also accept clubId for backwards compat with existing clients
        const clubIdRaw = formData.get("clubId");
        const clubId =
          typeof clubIdRaw === "string" && clubIdRaw.trim().length > 0
            ? clubIdRaw.trim()
            : undefined;
        // Resolve effective club key — prefer slug, fall back to legacy id field
        const effectiveClubKey = clubSlug ?? clubId;
        if (clubSlug && clubId && clubSlug !== clubId) {
          return NextResponse.json({ message: "clubSlug 与 clubId 不一致。" }, { status: 400 });
        }

        const files = parsed.files;

        if (files.length === 0) {
          await logUploadRejected({
            request: guardedRequest,
            userId: sessionUser.id,
            reason: "empty_files",
          });
          return NextResponse.json({ message: "No files uploaded." }, { status: 400 });
        }

        // Multipart parsing can outlive the original grant or session. Use current roles/scopes.
        let currentUser;
        try { currentUser = await getSessionUser({ requireCurrentAuthorization: true }); }
        catch (error) {
          logUploadError("POST", error);
          return NextResponse.json({ message: "授权服务暂不可用，请稍后重试。" }, { status: 503 });
        }
        if (!currentUser.id || currentUser.id !== sessionUser.id || currentUser.source !== "authjs" ||
            !Number.isFinite(currentUser.sessionExpiresAt) || !currentUser.sessionExpiresAt || currentUser.sessionExpiresAt <= Date.now()) {
          return NextResponse.json({ message: "Unauthorized." }, { status: 401 });
        }

        if (scope === "hall_portrait") {
          await enforceRateLimit({
            namespace: "api:uploads:hall-portrait", key: currentUser.id, limit: 5, windowMs: 60_000,
            requireDistributedInProduction: true,
          });
          if (!(await getShowcaseInvitationForUser(currentUser.id))) {
            throw new HallPortraitError(403, "仅受邀或正式成员可上传照片。");
          }
          if ([...formData.keys()].some(key => key !== "scope") || files.length !== 1) {
            throw new HallPortraitError(400, "请仅上传一张本人的照片。");
          }
          const [file] = files;
          if (file.size > MAX_HALL_PORTRAIT_BYTES) throw new HallPortraitError(413, "照片大小不能超过 5 MiB。");
          const uploaded = await uploadHallPortrait(file, currentUser.id, signal);
          await enqueueHallPortraitPhotoRequest(currentUser.id, uploaded);
          return NextResponse.json({ files: [uploaded] }, { status: 201 });
        }

        for (const file of files) {
          assertUploadAllowedForScope(scope, file.name, file.size);
        }

        const userScopedUploads = scope === "avatar";
        const clubScopedUploads = scope === "club";
        const storageBucket = userScopedUploads
          ? `user-${currentUser.id}`
          : clubScopedUploads
            ? effectiveClubKey
            : competitionId;

        if (!userScopedUploads && !clubScopedUploads && !competitionId) {
          await logUploadRejected({
            request: guardedRequest,
            userId: sessionUser.id,
            reason: "missing_competition_id",
          });
          return NextResponse.json(
            { message: "competitionId is required for uploads." },
            { status: 400 },
          );
        }

        if (clubScopedUploads && !effectiveClubKey) {
          await logUploadRejected({
            request: guardedRequest,
            userId: sessionUser.id,
            reason: "missing_club_id",
          });
          return NextResponse.json(
            { message: "clubSlug is required for club uploads." },
            { status: 400 },
          );
        }

        if (clubScopedUploads && effectiveClubKey) {
          const isAllowed =
            isSuperAdminRole(currentUser) ||
            currentUser.scopedClubSlugs.includes(effectiveClubKey);
          if (!isAllowed) {
            await logUploadRejected({
              request: guardedRequest,
              userId: sessionUser.id,
              reason: "club_scope_forbidden",
            });
            return NextResponse.json({ message: "Forbidden." }, { status: 403 });
          }
        }

        if (!userScopedUploads && !clubScopedUploads) {
          if (!isContentManagerRole(currentUser)) {
            await logUploadRejected({
              request: guardedRequest,
              userId: sessionUser.id,
              reason: "role_forbidden",
            });
            return NextResponse.json({ message: "Forbidden." }, { status: 403 });
          }

          try {
            assertCanEditCompetitionContent(
              currentUser,
              competitionId!,
            );
          } catch (error) {
            await logUploadRejected({
              request: guardedRequest,
              userId: sessionUser.id,
              reason: "competition_scope_forbidden",
              detail: error instanceof Error ? error.message : "forbidden",
            });
            return NextResponse.json({ message: "Forbidden." }, { status: 403 });
          }
        }

        const uploaded = await uploadFilesService({
          files,
          scope,
          competitionId: storageBucket,
          signal,
        });

        return NextResponse.json({ files: uploaded }, { status: 201 });
      } catch (error) {
        if (error instanceof RateLimitExceededError) {
          return NextResponse.json({ message: error.message },
            { status: 429, headers: { "Retry-After": String(error.retryAfterSeconds) } });
        }
        if (error instanceof RateLimitConfigurationError) {
          return NextResponse.json({ message: "上传限流暂不可用。" }, { status: 503 });
        }
        if (error instanceof HallPortraitError) {
          return NextResponse.json({ message: error.message }, { status: error.status });
        }
        if (signal?.aborted) {
          await logUploadRejected({ request: guardedRequest, userId: sessionUser.id, reason: "upload_aborted" });
          return NextResponse.json({ code: "UPLOAD_ABORTED" }, { status: 408 });
        }
        if (error instanceof MultipartUploadError) {
          await logUploadRejected({ request: guardedRequest, userId: sessionUser.id, reason: "multipart_rejected", detail: error.code });
          return NextResponse.json({ code: error.code }, { status: error.status });
        }
        if (error instanceof z.ZodError) {
          await logUploadRejected({
            request: guardedRequest,
            userId: sessionUser.id,
            reason: "invalid_payload",
          });
          return NextResponse.json({ message: "Invalid upload parameters." }, { status: 400 });
        }

        const rawMessage = error instanceof Error ? error.message : "Upload failed.";
        if (isClientUploadErrorMessage(rawMessage)) {
          await logUploadRejected({
            request: guardedRequest,
            userId: sessionUser.id,
            reason: "policy_rejected",
            detail: rawMessage,
          });
          return NextResponse.json({ message: rawMessage }, { status: 400 });
        }

        logUploadError("POST", error);
        throw error;
      } finally {
        try { await cleanup?.(); } finally { release?.(); }
      }
    },
  );
}

async function getResponse(request: Request) {
  return secureResponse(await getUpload(request), "privateNoStore");
}

export function POST(request: Request) { return withUploadTransport(request, () => postUpload(request)); }
export function GET(request: Request) { return withUploadTransport(request, () => getResponse(request)); }
export async function HEAD(request: Request) { const r = await GET(request); return new Response(null, { status: r.status, headers: r.headers }); }
const unsupported = (request: Request) => withUploadTransport(request, async () => new Response(null, { status: 405, headers: { Allow: "GET, HEAD, POST" } }));
export { unsupported as PUT, unsupported as PATCH, unsupported as DELETE };

export function OPTIONS(request: Request) { return withUploadTransport(request, async () => new Response(null, { status: 204, headers: { Allow: "GET, HEAD, POST, OPTIONS" } })); }
