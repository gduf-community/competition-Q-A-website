import { getParticipationCompetitions } from "@/server/repositories/participation-repository";
import { participationCapabilities, participationRequest } from "@/server/services/participation-service";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return participationRequest(request, [id], async ({ tx, ids, query, asOf, metadata, sessionUser }) => {
    const [competition] = await getParticipationCompetitions(tx, ids, query, asOf);
    return { ...metadata, competition, capabilities: participationCapabilities(sessionUser, competition.competitionId) };
  }, "overview");
}
