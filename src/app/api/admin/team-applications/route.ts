import { listTeamApplications } from "@/server/repositories/team-repository";
import { teamApi, teamQuery } from "@/app/api/team-http";
export function GET(request: Request) {
  return teamApi(request, async (request, actor) => { const query = teamQuery(request); return listTeamApplications(actor, { role: "admin", page: query.page, status: query.status ?? "pending_admin_review", competitionId: query.competitionId }); });
}
