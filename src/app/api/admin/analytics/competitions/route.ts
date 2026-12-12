import { getParticipationCompetitions } from "@/server/repositories/participation-repository";
import { participationRequest } from "@/server/services/participation-service";

export async function GET(request: Request) {
  return participationRequest(request, null, async ({ tx, ids, query, asOf, metadata, selected }) => ({
    ...metadata, competitions: await getParticipationCompetitions(tx, ids, query, asOf),
    total: selected, page: query.page, pageSize: query.pageSize,
  }), "list");
}
