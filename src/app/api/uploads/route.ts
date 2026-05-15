import { NextResponse } from "next/server";
import { z } from "zod";

import { isContentManagerRole } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { resolveMimeTypeFromBytes } from "@/lib/storage/file-security";
import { readUploadedFile } from "@/lib/storage/storage-driver";
import { normalizeUploadStorageKey } from "@/lib/storage/public-url";
import { canUserDownloadRegistrationAttachment } from "@/server/repositories/application-repository";
import { assertCanEditCompetitionContent } from "@/server/permissions/competition-permissions";
import { uploadFilesService } from "@/server/services/upload-service";

const scopeSchema = z.enum(["notice", "competition", "avatar", "experience_cover"]);
const storageKeySchema = z.string().min(1);
const storageScopeSchema = z.enum([
  "registration",
  "notice",
  "competition",
  "avatar",
  "experience_cover",
]);

const PUBLIC_DOWNLOAD_SCOPES = new Set<z.infer<typeof storageScopeSchema>>([
  "notice",
  "competition",
]);

function parseScopeFromStorageKey(storageKey: string) {
  const segments = storageKey.split("/");
  if (segments.length < 4 || segments[0] !== "uploads") {
    return null;
  }

  const parsed = storageScopeSchema.safeParse(segments[1]);
  if (!parsed.success) {
    return null;
  }

  return {
    scope: parsed.data,
  };
}

function isSafeUploadStorageKey(storageKey: string) {
  if (storageKey.includes("\\") || storageKey.includes("..")) {
    return false;
  }

  const pattern = /^uploads\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
  if (!pattern.test(storageKey)) {
    return false;
  }

  const segments = storageKey.split("/");
  return segments.every((segment) => segment.length > 0);
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const rawStorageKey = storageKeySchema.parse(searchParams.get("key"));
    const storageKey = normalizeUploadStorageKey(rawStorageKey);
    if (!isSafeUploadStorageKey(storageKey)) {
      return NextResponse.json({ message: "Invalid file key." }, { status: 400 });
    }

    const parsedStorageKey = parseScopeFromStorageKey(storageKey);
    if (!parsedStorageKey) {
      return NextResponse.json({ message: "Invalid file key." }, { status: 400 });
    }

    if (!PUBLIC_DOWNLOAD_SCOPES.has(parsedStorageKey.scope)) {
      const sessionUser = await getSessionUser();
      if (!sessionUser.id) {
        return NextResponse.json({ message: "Unauthorized." }, { status: 401 });
      }

      if (
        parsedStorageKey.scope === "registration" &&
        !isContentManagerRole(sessionUser.role)
      ) {
        const canDownload = await canUserDownloadRegistrationAttachment(
          sessionUser.id,
          storageKey,
        );
        if (!canDownload) {
          return NextResponse.json({ message: "Forbidden." }, { status: 403 });
        }
      }
    }

    const file = await readUploadedFile(storageKey);
    const fileName = storageKey.split("/").pop() ?? "download";
    const mimeType = resolveMimeTypeFromBytes(fileName, new Uint8Array(file));

    return new NextResponse(new Uint8Array(file), {
      status: 200,
      headers: {
        "Content-Type": mimeType,
        "Content-Disposition": `inline; filename="${encodeURIComponent(fileName)}"`,
        "Cache-Control": "private, max-age=60",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ message: "Invalid file key." }, { status: 400 });
    }
    console.error("[uploads:GET] failed:", error);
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

    if (scope === "experience_cover") {
      const invalidFile = files.find(
        (file) => !file.name.toLowerCase().endsWith(".png"),
      );
      if (invalidFile) {
        return NextResponse.json(
          { message: "Only PNG files are allowed for achievement images." },
          { status: 400 },
        );
      }
    }

    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "Unauthorized." }, { status: 401 });
    }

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
    if (error instanceof z.ZodError) {
      return NextResponse.json({ message: "Invalid upload parameters." }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : "Upload failed.";
    const isClientError =
      message.includes("not allowed") ||
      message.includes("exceeds limit") ||
      message.includes("Too many files") ||
      message.includes("Empty file") ||
      message.includes("competitionId is required") ||
      message.includes("does not match extension");
    console.error("[uploads:POST] failed:", error);
    return NextResponse.json({ message }, { status: isClientError ? 400 : 500 });
  }
}
