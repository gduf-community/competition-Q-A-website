import { createTeam, listTeams } from "@/server/repositories/team-repository";
import { readTeamJson, publicTeamApi, teamApi, teamContext, teamQuery } from "@/app/api/team-http";
export function GET(request: Request) {
  return publicTeamApi(request, async (request, actor) => {
    const query = teamQuery(request);
    return listTeams({ competitionId: query.competitionId, selectedSubTrack: query.params.get("selectedSubTrack")?.trim() || undefined, page: query.page }, actor.id);
  });
}
export function POST(request: Request) {
  return teamApi(request, async (request, actor) => createTeam(await readTeamJson(request, 65_536), teamContext(request, actor)));
}
