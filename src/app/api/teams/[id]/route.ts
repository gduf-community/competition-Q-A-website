import { commandTeam, teamDetail } from "@/server/repositories/team-repository";
import { readTeamJson, publicTeamApi, teamApi, teamContext, teamId } from "@/app/api/team-http";
type Context = { params: Promise<{ id: string }> };
export function GET(request: Request, context: Context) {
  return publicTeamApi(request, async (_request, actor) => teamDetail(teamId((await context.params).id), actor));
}
export function PATCH(request: Request, context: Context) {
  return teamApi(request, async (request, actor) => commandTeam(teamId((await context.params).id), "update", await readTeamJson(request), teamContext(request, actor)));
}
