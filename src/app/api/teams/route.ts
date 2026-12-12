import { createTeam, listTeams } from "@/server/repositories/team-repository";
import { readTeamJson, publicTeamApi, teamApi, teamContext, teamQuery } from "@/app/api/team-http";
export function GET(request: Request) {
  return publicTeamApi(request, async request => {
    const query = teamQuery(request);
    return listTeams({ competitionId: query.competitionId, selectedSubTrack: query.params.has("selectedSubTrack") ? query.params.get("selectedSubTrack")! : undefined, recruiting: query.params.get("recruiting") === "1", page: query.page });
  });
}
export function POST(request: Request) {
  return teamApi(request, async (request, actor) => createTeam(await readTeamJson(request), teamContext(request, actor)));
}
