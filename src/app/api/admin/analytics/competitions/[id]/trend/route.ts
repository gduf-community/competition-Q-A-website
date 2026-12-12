import { getParticipationTrend } from "@/server/repositories/participation-trend";
import { participationRequest } from "@/server/services/participation-service";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return participationRequest(request, [id], async ({ tx, query, asOf, metadata }) => {
    const { historyComplete, ...trend } = await getParticipationTrend(tx, id.toLowerCase(), query, asOf);
    if (historyComplete) return { ...metadata, ...trend };
    return { ...metadata, ...trend, dataStatus: "partial", coverage: { ...metadata.coverage, history: "partial" } };
  }, "trend");
}
