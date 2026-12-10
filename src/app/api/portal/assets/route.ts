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
// If-None-Match uses weak comparison; commas inside quoted opaque tags are data.
function matchesIfNoneMatch(value: string | null, current: string) {
  if (value === null) return false;
  const input = value.replace(/^[ \t]+|[ \t]+$/g, "");
  if (input === "*") return true;
  let offset = 0, matched = false;
  const expected = current.replace(/^W\//, "");
  while (offset < input.length) {
    while (/[ \t,]/.test(input[offset] ?? "") && offset < input.length) offset++;
    if (offset === input.length) break;
    const start = offset;
    if (input.startsWith("W/", offset)) offset += 2;
    if (input[offset++] !== '\"') return false;
    while (offset < input.length && input[offset] !== '\"') {
      const code = input.charCodeAt(offset++);
      if (!(code === 0x21 || code >= 0x23 && code <= 0x7e || code >= 0x80 && code <= 0xff)) return false;
    }
    if (offset === input.length) return false;
    offset++;
    matched ||= input.slice(start, offset).replace(/^W\//, "") === expected;
    while (offset < input.length && /[ \t]/.test(input[offset])) offset++;
    if (offset < input.length && input[offset++] !== ",") return false;
  }
  return matched;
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
        const match = matchesIfNoneMatch(request.headers.get('if-none-match'), headers.ETag);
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
