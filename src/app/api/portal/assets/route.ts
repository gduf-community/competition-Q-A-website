import { MAX_SINGLE_FILE_SIZE_BYTES } from "@/lib/storage/upload-policy";
import { withPublicReadTiming } from "@/lib/server/public-read-timing";
import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { z } from "zod";
import { secureResponse } from "@/lib/security/response-headers";
import { headUploadedFile, readUploadedFileWithMetadata } from "@/lib/storage/storage-driver";
import type { UploadedFileHead } from "@/lib/storage/types";
import { assertFileContentMatchesExtension, resolveMimeTypeFromBytes } from "@/lib/storage/file-security";
import { parseUploadStorageKey } from "@/lib/storage/storage-key";
import { getPublicAssetVersion } from "@/server/services/public-asset-service";
import { enforceRateLimit, RateLimitExceededError, resolveRateLimitClientKey } from "@/lib/security/rate-limit";

const schema = z.object({key:z.string().max(512),version:z.string().regex(/^[a-f0-9]{64}$/),check:z.literal('1').optional()}).strict();
const error = (status:number,code:string) => secureResponse(NextResponse.json({code},{status}),"privateNoStore");
function assetHeaders(version: string, metadata: UploadedFileHead, fileName: string) {
  const tag = createHash("sha256").update(JSON.stringify([version, metadata.etag])).digest("hex");
  return { 'Content-Type': metadata.mimeType,
    'Content-Length': String(metadata.sizeBytes),
    'Content-Disposition': `${metadata.mimeType.startsWith("image/") ? "inline" : "attachment"}; filename="${encodeURIComponent(fileName)}"`,
    'X-Public-Asset-Version': version, 'ETag': `W/"${tag}"`,
    'Last-Modified': metadata.lastModified.toUTCString(), 'Cache-Control': 'public, max-age=0, must-revalidate' };
}
export async function GET(request:Request) {
  return withPublicReadTiming(request, "asset", async (request, measure) => {
    const input=schema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!input.success) return error(400,'INVALID_REQUEST');
    const key=parseUploadStorageKey(input.data.key);
    if (!key || key.storageKey !== input.data.key) return error(400,'INVALID_REQUEST');
    try {
      await enforceRateLimit({namespace:'public-assets',key:resolveRateLimitClientKey(request),limit:120,windowMs:60_000});
      const version=await measure("eligibility", () => getPublicAssetVersion(key.storageKey));
      if (!version || version !== input.data.version) return error(404,'NOT_FOUND');
      if (input.data.check) return secureResponse(NextResponse.json({version}), 'privateNoStore');
      if (request.method === 'HEAD' || request.headers.has('if-none-match')) {
        const metadata = await measure("storage", () => headUploadedFile(key.storageKey, request.signal));
        if (version !== await measure("eligibility", () => getPublicAssetVersion(key.storageKey))) return error(404,'NOT_FOUND');
        const headers = assetHeaders(version, metadata, key.fileName);
        const match = request.headers.get('if-none-match')?.split(',').some(tag => tag.trim() === '*' || tag.trim().replace(/^W\//, '') === headers.ETag.replace(/^W\//, ''));
        if (match) return secureResponse(new NextResponse(null, { status: 304, headers }));
        if (request.method === 'HEAD') return secureResponse(new NextResponse(null, { headers }));
      }
      const { file, metadata }=await measure("storage", () => readUploadedFileWithMetadata(key.storageKey, request.signal, MAX_SINGLE_FILE_SIZE_BYTES));
      if (version !== await measure("eligibility", () => getPublicAssetVersion(key.storageKey))) return error(404,'NOT_FOUND');
      try { assertFileContentMatchesExtension(key.fileName, file); }
      catch { return error(415,'UNSUPPORTED_MEDIA_TYPE'); }
      const mime=resolveMimeTypeFromBytes(key.fileName,file);
      const response=secureResponse(new NextResponse(new Uint8Array(file.buffer, file.byteOffset, file.byteLength),{headers:{
        ...assetHeaders(version, metadata, key.fileName), 'Content-Type':mime,
      }}));
      response.headers.set('Cache-Control','public, max-age=0, must-revalidate');
      return response;
    } catch (cause) {
      if (cause instanceof RateLimitExceededError) {
        const response=error(429,'RATE_LIMITED'); response.headers.set('Retry-After',String(cause.retryAfterSeconds)); return response;
      }
      if ((cause as {code?:string})?.code === 'ENOENT' || ['NoSuchKey','NotFound'].includes((cause as {name?:string})?.name ?? '')) return error(404,'NOT_FOUND');
      return error(503,'UNAVAILABLE');
    }
  });
}
export async function HEAD(request: Request) {
  const response = await GET(request);
  return new Response(null, { status: response.status, headers: response.headers });
}
