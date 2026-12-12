import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { listTeamNotifications } from "@/server/services/team-notification-service";

export async function GET(request: Request) {
  return withApiGuard(request, {
    scope: "api:me:team-notifications", auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    rateLimit: { namespace: "api:me:team-notifications", limit: 60, windowMs: 60_000 },
    onError: () => jsonWithPrivateNoStore({ code: "SERVICE_UNAVAILABLE", message: "暂时无法读取组队通知。" }, { status: 503 }),
  }, async ({ sessionUser }) =>
    jsonWithPrivateNoStore({ items: await listTeamNotifications(sessionUser.id!) }));
}
