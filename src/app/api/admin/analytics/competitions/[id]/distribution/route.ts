import { getParticipationDistributions } from "@/server/repositories/participation-distribution";
import { participationRequest } from "@/server/services/participation-service";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return participationRequest(request, [id], async ({ tx, ids, query, asOf, metadata }) => {
    const distributions = await getParticipationDistributions(tx, ids!, query, asOf);
    return { ...metadata, ...distributions.get(ids![0]) };
  }, "distribution");
}
