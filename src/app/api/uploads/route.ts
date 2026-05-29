import { NextResponse } from "next/server";
import { z } from "zod";

import { canAccessDashboard, isContentManagerRole } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import {
  enforceRateLimit,
  RateLimitExceededError,
  resolveRateLimitClientKey,
} from "@/lib/security/rate-limit";
import { resolveMimeTypeFromBytes } from "@/lib/storage/file-security";
import { assertUploadAllowedForScope } from "@/lib/storage/upload-policy";
import { readUploadedFile } from "@/lib/storage/storage-driver";
import { normalizeUploadStorageKey } from "@/lib/storage/public-url";
import { parseUploadStorageKey } from "@/lib/storage/storage-key";
import { canUserDownloadRegistrationAttachment } from "@/server/repositories/application-repository";
import { assertCanEditCompetitionContent } from "@/server/permissions/competition-permissions";
import { uploadFilesService } from "@/server/services/upload-service";

const scopeSchema = z.enum(["notice", "competition", "avatar", "experience_cover"]);
const storageKeySchema = z.string().trim().min(1).max(512);
const STORAGE_KEY_PATTERN =
  /^uploads\/(registration|notice|competition|avatar|experience_cover)\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const PUBLIC_DOWNLOAD_SCOPE_CANDIDATES = new Set(["notice", "competition"]);
const ALWAYS_PRIVATE_SCOPES = new Set(["registration", "avatar", "experience_cover"]);

function logUploadError(operation: "GET" | "POST", error: unknown) {
  if (error instanceof z.ZodError) {
    console.error(`[uploads:${operation}] failed: invalid-request`);
    return;
  }

  if (error instanceof RateLimitExceededError) {
    console.error(`[uploads:${operation}] failed: rate-limited`);
    return;
  }

  if (error instanceof Error) {
    if (process.env.NODE_ENV === "production") {
      console.error(`[uploads:${operation}] failed: ${error.name}`);
      return;
    }
    console.error(`[uploads:${operation}] failed: ${error.name} ${error.message}`);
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
    return new Set<string>();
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

const PUBLIC_DOWNLOAD_SCOPES = getPublicDownloadScopes();

export async function GET(request: Request) {
  try {
    const downloadRateLimitKey = resolveRateLimitClientKey(request);
    enforceRateLimit({
      namespace: "api:uploads:get",
      key: downloadRateLimitKey,
      limit: 120,
      windowMs: 60_000,
      message: "下载请求过于频繁，请稍后再试。",
    });

    const { searchParams } = new URL(request.url);
    const rawStorageKey = storageKeySchema.parse(searchParams.get("key"));
    const storageKey = normalizeUploadStorageKey(rawStorageKey);
    if (!STORAGE_KEY_PATTERN.test(storageKey)) {
      return NextResponse.json({ message: "Invalid file key." }, { status: 400 });
    }
    const parsedStorageKey = parseUploadStorageKey(storageKey);
    if (!parsedStorageKey) {
      return NextResponse.json({ message: "Invalid file key." }, { status: 400 });
    }
    if (parsedStorageKey.storageKey !== storageKey) {
      return NextResponse.json({ message: "Invalid file key." }, { status: 400 });
    }

    const scope = parsedStorageKey.scope;
    const isPublicScope =
      !ALWAYS_PRIVATE_SCOPES.has(scope) && PUBLIC_DOWNLOAD_SCOPES.has(scope);
    if (!isPublicScope) {
      const sessionUser = await getSessionUser();
      if (!sessionUser.id) {
        return NextResponse.json({ message: "Unauthorized." }, { status: 401 });
      }

      if (scope === "registration" && !canAccessDashboard(sessionUser.role)) {
        const canDownload = await canUserDownloadRegistrationAttachment(
          sessionUser.id,
          storageKey,
        );
        if (!canDownload) {
          return NextResponse.json({ message: "Forbidden." }, { status: 403 });
        }
      }
    }

    const file = await readUploadedFile(parsedStorageKey.storageKey);
    const fileName = parsedStorageKey.fileName;
    const mimeType = resolveMimeTypeFromBytes(fileName, new Uint8Array(file));
    const dispositionType = mimeType.startsWith("image/") ? "inline" : "attachment";

    return new NextResponse(new Uint8Array(file), {
      status: 200,
      headers: {
        "Content-Type": mimeType,
        "Content-Disposition": `${dispositionType}; filename="${encodeURIComponent(fileName)}"`,
        "Cache-Control": "private, max-age=60",
        "X-Content-Type-Options": "nosniff",
      },
    });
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
    return NextResponse.json({ message: "File not found." }, { status: 404 });
  }
}

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const scopeRaw = formData.get("scope");
    if (typeof scopeRaw !== "string" || scopeRaw.trim().length === 0) {
      return NextResponse.json({ message: "scope is required." }, { status: 400 });
    }
    const scope = scopeSchema.parse(scopeRaw.trim());
    const competitionIdRaw = formData.get("competitionId");
    const competitionId =
      typeof competitionIdRaw === "string" && competitionIdRaw.trim().length > 0
        ? competitionIdRaw.trim()
        : undefined;

    const files = formData
      .getAll("files")
      .filter((item): item is File => item instanceof File);

    if (files.length === 0) {
      return NextResponse.json({ message: "No files uploaded." }, { status: 400 });
    }

    for (const file of files) {
      assertUploadAllowedForScope(scope, file.name, file.size);
    }

    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "Unauthorized." }, { status: 401 });
    }
    const rateLimitKey = resolveRateLimitClientKey(request, sessionUser.id);
    enforceRateLimit({
      namespace: "api:uploads:post",
      key: rateLimitKey,
      limit: 12,
      windowMs: 60_000,
      message: "上传操作过于频繁，请稍后再试。",
    });

    const userScopedUploads = scope === "avatar" || scope === "experience_cover";

    if (!userScopedUploads && !competitionId) {
      return NextResponse.json(
        { message: "competitionId is required for uploads." },
        { status: 400 },
      );
    }

    if (!userScopedUploads) {
      if (!isContentManagerRole(sessionUser.role)) {
        return NextResponse.json({ message: "Forbidden." }, { status: 403 });
      }

      assertCanEditCompetitionContent(
        {
          role: sessionUser.role,
          scopedCompetitionIds: sessionUser.scopedCompetitionIds,
        },
        competitionId!,
      );
    }

    const uploaded = await uploadFilesService({
      files,
      scope,
      competitionId,
    });

    return NextResponse.json({ files: uploaded }, { status: 201 });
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
      return NextResponse.json({ message: "Invalid upload parameters." }, { status: 400 });
    }
    const rawMessage = error instanceof Error ? error.message : "Upload failed.";
    const isClientError =
      rawMessage.includes("not allowed") ||
      rawMessage.includes("exceeds limit") ||
      rawMessage.includes("Too many files") ||
      rawMessage.includes("Empty file") ||
      rawMessage.includes("competitionId is required") ||
      rawMessage.includes("does not match extension");
    logUploadError("POST", error);
    const responseMessage = isClientError ? rawMessage : "Upload failed.";
    return NextResponse.json(
      { message: responseMessage },
      { status: isClientError ? 400 : 500 },
    );
  }
}
