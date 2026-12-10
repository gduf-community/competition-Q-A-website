import { NextResponse } from "next/server";

import { withApiGuard } from "@/lib/security/api-guard";
import {
  enforceRateLimit,
  RateLimitExceededError,
  resolveRateLimitClientKey,
} from "@/lib/security/rate-limit";
import { withSecurityHeaders } from "@/lib/security/response-headers";
import { resolveMimeTypeFromBytes } from "@/lib/storage/file-security";
import { readUploadedFileWithMetadata } from "@/lib/storage/storage-driver";
import { MAX_SINGLE_FILE_SIZE_BYTES } from "@/lib/storage/upload-policy";
import { getPublicCompetitionAttachment } from "@/server/repositories/competition-repository";

function notFound() {
  return NextResponse.json({ message: "文件不存在。" }, { status: 404 });
}

function unavailable() {
  return NextResponse.json({ message: "文件暂时无法下载。" }, { status: 503 });
}

function contentDisposition(fileName: string): string {
  const fallback = (fileName || "attachment")
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\\r\n]/g, "_")
    .slice(0, 120) || "attachment";
  const encoded = encodeURIComponent(fileName || "attachment").replace(
    /['()]/g,
    (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; attachmentId: string }> },
) {
  return withApiGuard(
    request,
    { scope: "api:portal:competition-attachment" },
    async () => {
      const { id, attachmentId } = await params;

      try {
        await enforceRateLimit({
          namespace: "api:portal:competition-attachment",
          key: resolveRateLimitClientKey(request),
          limit: 120,
          windowMs: 60_000,
          message: "下载请求过于频繁，请稍后再试。",
        });

        const attachment = await getPublicCompetitionAttachment(
          id,
          attachmentId,
        );
        if (!attachment) return notFound();

        const { file } = await readUploadedFileWithMetadata(
          attachment.storageKey, request.signal, MAX_SINGLE_FILE_SIZE_BYTES,
        );
        // Re-check after reading so an offline/admin-only change cannot be
        // bypassed by a request that started while the attachment was public.
        if (!(await getPublicCompetitionAttachment(id, attachmentId))) {
          return notFound();
        }

        const mimeType = resolveMimeTypeFromBytes(
          attachment.name,
          file,
        );
        return new NextResponse(new Uint8Array(file.buffer, file.byteOffset, file.byteLength), {
          status: 200,
          ...withSecurityHeaders(
            {
              headers: {
                "Content-Type": mimeType,
                "Content-Disposition": contentDisposition(attachment.name),
                "Cache-Control": "private, no-store, max-age=0",
              },
            },
            "privateNoStore",
          ),
        });
      } catch (error) {
        if (error instanceof RateLimitExceededError) {
          const response = NextResponse.json(
            { message: "下载请求过于频繁，请稍后再试。" },
            { status: 429 },
          );
          response.headers.set("Retry-After", String(error.retryAfterSeconds));
          return response;
        }
        const code = (error as { code?: string })?.code;
        const name = (error as { name?: string })?.name;
        if (code === "ENOENT" || name === "NoSuchKey") return notFound();
        return unavailable();
      }
    },
  );
}
