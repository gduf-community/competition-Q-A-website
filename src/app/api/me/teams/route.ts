import { myTeams } from "@/server/repositories/team-repository";
import { teamApi } from "@/app/api/team-http";
export function GET(request: Request) {
  return teamApi(request, async (request, actor) =>
    myTeams(actor, new URL(request.url).searchParams.get("view") === "overview" ? "overview" : "full"));
}
