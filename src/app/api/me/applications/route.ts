import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { listApplicationsVisibleToUser } from "@/server/repositories/application-repository";

export async function GET(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:me:applications:list",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:me:applications:list",
        limit: 60,
        windowMs: 60_000,
        message: "报名列表请求过于频繁，请稍后再试。",
      },
    },
    async ({ sessionUser }) => {
      const applications = await listApplicationsVisibleToUser({
        userId: sessionUser.id!,
        email: sessionUser.email,
      });

      const { id, name, email, role, roles, scopedCompetitionIds, scopedClubSlugs, source } = sessionUser;
      return jsonWithPrivateNoStore({ applications,
        sessionUser: { id, name, email, role, roles, scopedCompetitionIds, scopedClubSlugs, source } });
    },
  );
}
