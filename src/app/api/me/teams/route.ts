import { myTeams } from "@/server/repositories/team-repository";
import { teamApi } from "@/app/api/team-http";
export function GET(request: Request) { return teamApi(request, async (_request, actor) => myTeams(actor)); }
