import { getParticipationIntersection } from "@/server/repositories/participation-relations";
import { auditParticipationDisclosure, participationRequest } from "@/server/services/participation-service";

export async function POST(request: Request) {
  return participationRequest(request, null, async ({ tx, pair, query, asOf, sessionUser, metadata }) => {
    const result = await getParticipationIntersection(tx, pair!, query, asOf);
    await auditParticipationDisclosure(tx, sessionUser, pair!, "intersection", result.participants.length);
    return { ...metadata, ...result };
  }, "intersection");
}
