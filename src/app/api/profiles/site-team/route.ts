import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore as json } from "@/lib/security/response-headers";
import { listSiteTeamMembers } from "@/server/repositories/profile-repository";
import { messagingFlags } from "@/lib/messaging-flags";

export async function GET(request: Request) {
  return withApiGuard(request, {
    scope: "api:profiles:site-team", redactErrorDetails: true,
    rateLimit: { namespace: "profiles:site-team", limit: 120, windowMs: 60_000 },
  }, async () => {
    if (new URL(request.url).search) {
      return json({ code: "INVALID_REQUEST", message: "团队名录不接受查询参数。" }, { status: 400 });
    }
    const flags = messagingFlags();
    const members = await listSiteTeamMembers();
    return json({ members: members.map(member => ({
      ...member, acceptsMessages: member.acceptsMessages && flags.site && !flags.readOnly,
    })) });
  });
}
