import { participantRequest } from "@/server/services/participation-people-service";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return participantRequest(request, id, "list");
}
