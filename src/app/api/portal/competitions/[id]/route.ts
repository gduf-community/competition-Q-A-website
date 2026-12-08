import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { withApiGuard } from "@/lib/security/api-guard";
import { getCompetitionById, listPublicCompetitionAttachments, type PublicCompetitionAttachmentRow } from "@/server/repositories/competition-repository";
import { uploadedFileExists } from "@/lib/storage/storage-driver";
import { toPublicCompetitionSummary, type PublicCompetitionDetail } from "@/lib/contracts/public-portal";
import { reportEvent } from "@/lib/server/observability";
export async function GET(request: Request, {params}: {params: Promise<{id: string}>}) {
  return withApiGuard(request, {scope: "api:portal:competition"}, async ({sessionUser}) => {
    const {id} = await params;
    const trackView = new URL(request.url).searchParams.get("trackView") !== "0";
    const value = await getCompetitionById(id);
    if (!value || ["draft", "archived"].includes(value.status)) return Response.json({message: "比赛不存在。"}, {status: 404});
    const attachmentRows = (
      await Promise.all(
        (await listPublicCompetitionAttachments(id)).map(async (item) =>
          (await uploadedFileExists(item.storageKey)) ? item : null,
        ),
      )
    ).filter((item): item is PublicCompetitionAttachmentRow => item !== null);
    const competition: PublicCompetitionDetail = {...toPublicCompetitionSummary(value),
      location: value.location, coverLabel: value.coverLabel, description: value.description,
      highlights: value.highlights, timeline: value.timeline, faqs: value.faqs,
      attachments: attachmentRows.map((item) => item.name), attachmentLinks: attachmentRows.map((item) => ({
        id: item.id,
        name: item.name,
        href: `/api/portal/competitions/${encodeURIComponent(id)}/attachments/${encodeURIComponent(item.id)}`,
      })), relatedQuestions: value.relatedQuestions};
    if (trackView) {
      await reportEvent({userId: sessionUser.id, eventType: "view_competition_detail", targetType: "competition", targetId: id, sourcePage: "/api/portal/competitions/[id]"});
    }
    return Response.json(await resolvePublicAssetUrls({competition}));
  });
}
