import { withPublicReadTiming } from "@/lib/server/public-read-timing";
import { withApiGuard } from "@/lib/security/api-guard";
// Regional decision remains in the API proxy. This endpoint has no identity or business payload.
export async function GET(request: Request) {
  return withPublicReadTiming(request, "access", (timedRequest) => withApiGuard(timedRequest, {scope: "api:web:access"}, async () => new Response(null,{status: 204})));
}
