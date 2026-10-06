import { withApiGuard } from "@/lib/security/api-guard";
// Regional decision remains in the API proxy. This endpoint has no identity or business payload.
export async function GET(request: Request) {
  return withApiGuard(request, {scope: "api:web:access"}, async () => new Response(null,{status: 204}));
}
