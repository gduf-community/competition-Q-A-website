import { z } from "zod";
import { withApiGuard } from "@/lib/security/api-guard";
import { readApplicationJson } from "@/lib/security/application-json";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { markTeamNotificationsRead } from "@/server/services/team-notification-service";

const input = z.object({ ids: z.array(z.uuid()).min(1).max(50) }).strict();

export async function POST(request: Request) {
  return withApiGuard(request, {
    scope: "api:me:team-notifications:read", auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    rateLimit: { namespace: "api:me:team-notifications:read", limit: 30, windowMs: 60_000 },
    onError: error => error instanceof z.ZodError || error instanceof SyntaxError
      ? jsonWithPrivateNoStore({ code: "INVALID_INPUT", message: "请选择要标记的组队通知。" }, { status: 422 })
      : jsonWithPrivateNoStore({ code: "SERVICE_UNAVAILABLE", message: "暂时无法保存已读状态。" }, { status: 503 }),
  }, async ({ request, sessionUser }) => {
    const body = await readApplicationJson(request, "组队通知");
    if (body instanceof Response) return body;
    const { ids } = input.parse(body);
    await markTeamNotificationsRead(sessionUser.id!, ids);
    return jsonWithPrivateNoStore({ success: true });
  });
}
