import { teamCompetitionOptions } from "@/server/repositories/team-repository";
import { publicTeamApi } from "@/app/api/team-http";
export function GET(request: Request) { return publicTeamApi(request, async () => teamCompetitionOptions()); }
