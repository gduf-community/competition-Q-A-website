import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { withApiGuard } from "@/lib/security/api-guard";
import { getCompetitionById } from "@/server/repositories/competition-repository";
import { toPublicCompetitionSummary, type PublicCompetitionDetail } from "@/lib/contracts/public-portal";
import { reportEvent } from "@/lib/server/observability";
export async function GET(request: Request, {params}: {params: Promise<{id: string}>}) {
  return withApiGuard(request, {scope: "api:portal:competition"}, async ({sessionUser}) => {
    const {id} = await params;
    const value = await getCompetitionById(id);
    if (!value || ["draft", "archived"].includes(value.status)) return Response.json({message: "比赛不存在。"}, {status: 404});
    const competition: PublicCompetitionDetail = {...toPublicCompetitionSummary(value),
      location: value.location, coverLabel: value.coverLabel, description: value.description,
      highlights: value.highlights, timeline: value.timeline, faqs: value.faqs,
      attachments: value.attachments, relatedQuestions: value.relatedQuestions};
    await reportEvent({userId: sessionUser.id, eventType: "view_competition_detail", targetType: "competition", targetId: id, sourcePage: "/api/portal/competitions/[id]"});
    return Response.json(await resolvePublicAssetUrls({competition}));
  });
}
