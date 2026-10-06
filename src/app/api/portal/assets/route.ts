import { NextResponse } from "next/server";
import { z } from "zod";
import { secureResponse } from "@/lib/security/response-headers";
import { readUploadedFile } from "@/lib/storage/storage-driver";
import { assertFileContentMatchesExtension, resolveMimeTypeFromBytes } from "@/lib/storage/file-security";
import { parseUploadStorageKey } from "@/lib/storage/storage-key";
import { getPublicAssetVersion } from "@/server/services/public-asset-service";
import { enforceRateLimit, RateLimitExceededError, resolveRateLimitClientKey } from "@/lib/security/rate-limit";

const schema = z.object({key:z.string().max(512),version:z.string().regex(/^[a-f0-9]{64}$/),check:z.literal('1').optional()}).strict();
const error = (status:number,code:string) => secureResponse(NextResponse.json({code},{status}),"privateNoStore");
export async function GET(request:Request) {
  const input=schema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!input.success) return error(400,'INVALID_REQUEST');
  const key=parseUploadStorageKey(input.data.key);
  if (!key || key.storageKey !== input.data.key) return error(400,'INVALID_REQUEST');
  try {
    await enforceRateLimit({namespace:'public-assets',key:resolveRateLimitClientKey(request),limit:120,windowMs:60_000});
    const version=await getPublicAssetVersion(key.storageKey);
    if (!version || version !== input.data.version) return error(404,'NOT_FOUND');
    if (input.data.check) return secureResponse(NextResponse.json({version}), 'privateNoStore');
    const file=await readUploadedFile(key.storageKey);
    if (version !== await getPublicAssetVersion(key.storageKey)) return error(404,'NOT_FOUND');
    try { assertFileContentMatchesExtension(key.fileName, file); }
    catch { return error(415,'UNSUPPORTED_MEDIA_TYPE'); }
    const mime=resolveMimeTypeFromBytes(key.fileName,file);
    const response=secureResponse(new NextResponse(new Uint8Array(file),{headers:{
      'Content-Type':mime,
      'Content-Disposition':`${mime.startsWith("image/") ? "inline" : "attachment"}; filename="${encodeURIComponent(key.fileName)}"`,
      'X-Public-Asset-Version':version,
    }}));
    response.headers.set('Cache-Control','public, max-age=0, must-revalidate');
    return response;
  } catch (cause) {
    if (cause instanceof RateLimitExceededError) {
      const response=error(429,'RATE_LIMITED'); response.headers.set('Retry-After',String(cause.retryAfterSeconds)); return response;
    }
    if ((cause as {code?:string})?.code === 'ENOENT' || (cause as {name?:string})?.name === 'NoSuchKey') return error(404,'NOT_FOUND');
    return error(503,'UNAVAILABLE');
  }
}
