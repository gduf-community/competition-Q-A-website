import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore, secureResponse } from "@/lib/security/response-headers";
import { openSituationLiveStream } from "@/server/services/security-situation-live-service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const response = await withApiGuard(request, {
    scope: "api:admin:security:situation:live", auth: true, requireCurrentAuthorization: true,
    redactErrorDetails: true,
    rateLimit: { namespace: "security:situation:live", limit: 30, windowMs: 60_000 },
  }, async ({ sessionUser }) => {
    if (!canManageSecurityCenter(sessionUser)) return jsonWithPrivateNoStore({ message: "无权访问" }, { status: 403 });
    return openSituationLiveStream(request, sessionUser);
  });
  return response.headers.get("content-type")?.startsWith("text/event-stream") ? secureResponse(response, "eventStream") : response;
}