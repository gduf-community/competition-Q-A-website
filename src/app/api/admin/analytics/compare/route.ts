import { requestedCompetitions } from "@/lib/admin/participation-query";
import { getParticipationComparison } from "@/server/repositories/participation-compare";
import { participationRequest } from "@/server/services/participation-service";

export async function GET(request: Request) {
  return participationRequest(request, requestedCompetitions(request), async ({ tx, metadata, ids, query, asOf }) => {
    const competitions = await getParticipationComparison(tx, ids!, query, asOf);
    const partial = competitions.some(c => Object.values(c.coverage).includes("partial"));
    return { ...metadata, dataStatus: partial ? "partial" : metadata.dataStatus, competitions };
  }, "compare");
}
