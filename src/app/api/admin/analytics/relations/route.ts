import { requestedCompetitions } from "@/lib/admin/participation-query";
import { getParticipationRelations } from "@/server/repositories/participation-relations";
import { participationCapabilities, participationRequest } from "@/server/services/participation-service";

export async function GET(request: Request) {
  return participationRequest(request, requestedCompetitions(request), async ({ tx, ids, query, asOf, sessionUser, metadata }) => {
    const { nodes, pairs } = await getParticipationRelations(tx, ids!, query, asOf);
    const readable = new Set(nodes.filter(n => participationCapabilities(sessionUser, n.competitionId).canReadParticipants)
      .map(n => n.competitionId));
    return { ...metadata, nodes, pairs: pairs.map(pair => ({ ...pair,
      canReadParticipants: pair.leftId !== pair.rightId && readable.has(pair.leftId) && readable.has(pair.rightId),
    })) };
  }, "relations");
}
