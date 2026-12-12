import { z } from "zod";
import { listTeamApplications } from "@/server/repositories/team-repository";
import { teamApi, teamQuery } from "@/app/api/team-http";
export function GET(request: Request) {
  return teamApi(request, async (request, actor) => { const query = teamQuery(request); const role = z.enum(["leader", "applicant"]).parse(query.params.get("role") ?? "applicant"); return listTeamApplications(actor, { role, page: query.page, status: query.status, competitionId: query.competitionId }); });
}
