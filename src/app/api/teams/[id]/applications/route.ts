import { commandTeam, listTeamApplications } from "@/server/repositories/team-repository";
import { readTeamJson, teamApi, teamContext, teamId, teamQuery } from "@/app/api/team-http";
type Context = { params: Promise<{ id: string }> };
export function GET(request: Request, context: Context) {
  return teamApi(request, async (request, actor) => { const query = teamQuery(request); return listTeamApplications(actor, { role: "leader", teamId: teamId((await context.params).id), page: query.page, status: query.status }); });
}
export function POST(request: Request, context: Context) {
  return teamApi(request, async (request, actor) => commandTeam(teamId((await context.params).id), "join", await readTeamJson(request), teamContext(request, actor)));
}
