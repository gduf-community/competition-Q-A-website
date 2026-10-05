import { NextResponse } from "next/server";
import { z } from "zod";
import { PUBLIC_PORTAL_RESOURCES } from "@/lib/contracts/public-portal";
import { secureResponse } from "@/lib/security/response-headers";
import { enforceRateLimit, RateLimitExceededError, resolveRateLimitClientKey } from "@/lib/security/rate-limit";
import { getCachedPublicPortalResource } from "@/server/services/public-portal-service";

const querySchema = z.object({
  keyword: z.string().trim().max(120).optional(),
  status: z.enum(["upcoming", "registration_open", "in_progress", "finished", "previous_recording"]).optional(),
  year: z.coerce.number().int().min(1900).max(9999).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
}).strict();

export async function GET(request: Request, { params }: { params: Promise<{ resource: string }> }) {
  const resource = z.enum(PUBLIC_PORTAL_RESOURCES).safeParse((await params).resource);
  const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!resource.success || !query.success) return secureResponse(NextResponse.json(
    { code: "INVALID_REQUEST", message: "无效的公开内容参数。" }, { status: 400 }), "privateNoStore");
  try {
    await enforceRateLimit({ namespace: "public-portal:read", key: resolveRateLimitClientKey(request), limit: 600, windowMs: 60_000 });
    const result = await getCachedPublicPortalResource(resource.data, query.data);
    const response = secureResponse(NextResponse.json(result));
    response.headers.set("Cache-Control", "public, max-age=0, must-revalidate");
    response.headers.set("X-Public-Generation", result.generation);
    return response;
  } catch (error) {
    if (error instanceof RateLimitExceededError) {
      const response = secureResponse(NextResponse.json({ code: "RATE_LIMITED", message: "公开内容请求过于频繁。" }, { status: 429 }), "privateNoStore");
      response.headers.set("Retry-After", String(error.retryAfterSeconds));
      return response;
    }
    return secureResponse(NextResponse.json({ code: "UNAVAILABLE", message: "公开内容暂不可用。" }, { status: 503 }), "privateNoStore");
  }
}
