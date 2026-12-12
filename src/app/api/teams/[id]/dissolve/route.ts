import { commandTeam } from "@/server/repositories/team-repository";
import { readTeamJson, teamApi, teamContext, teamId } from "@/app/api/team-http";
export function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return teamApi(request, async (request, actor) => commandTeam(teamId((await context.params).id), "dissolve", await readTeamJson(request), teamContext(request, actor)));
}
