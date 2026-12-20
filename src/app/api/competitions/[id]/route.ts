import { getSessionUser } from "@/lib/auth/session";
import { teamRegistrationMode } from "@/lib/competition-team-enrollment";
import { jsonWithPrivateNoStore as json } from "@/lib/security/response-headers";
import { reportApiError, reportEvent } from "@/lib/server/observability";
import {
  getCompetitionById,
  listPublicCompetitionAttachments,
} from "@/server/repositories/competition-repository";

function toCompetitionDetailPayload(
  competition: NonNullable<Awaited<ReturnType<typeof getCompetitionById>>>,
  attachmentNames: string[],
) {
  return {
    id: competition.id,
    title: competition.title,
    category: competition.category,
    competitionYear: competition.competitionYear,
    recognition: competition.recognition,
    status: competition.status,
    summary: competition.summary,
    department: competition.department,
    registrationMode: competition.registrationMode,
    teamRegistration: teamRegistrationMode(competition),
    maxTeamSize: competition.maxTeamSize,
    minTeamSize: competition.minTeamSize ?? 2,
    maxAdvisors: competition.maxAdvisors,
    advisorsRequired: competition.advisorsRequired,
    subTracks: competition.subTracks,
    registrationStartAt: competition.registrationStartAt,
    registrationEndAt: competition.registrationEndAt,
    eventStartAt: competition.eventStartAt,
    eventEndAt: competition.eventEndAt,
    location: competition.location,
    coverLabel: competition.coverLabel,
    description: competition.description,
    highlights: competition.highlights,
    timeline: competition.timeline,
    faqs: competition.faqs,
    attachments: attachmentNames,
    relatedQuestions: competition.relatedQuestions,
    officialUrl: competition.officialUrl,
    wechatArticleUrl: competition.wechatArticleUrl,
    ctaType: competition.ctaType,
    ctaLabelOverride: competition.ctaLabelOverride,
  };
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return json({ message: "Unauthorized." }, { status: 401 });
    }

    const { id } = await params;
    const competition = await getCompetitionById(id);
    if (!competition || competition.status === "draft") {
      return json({ message: "比赛不存在。" }, { status: 404 });
    }
    const publicAttachmentNames = (
      await listPublicCompetitionAttachments(competition.id)
    ).map((attachment) => attachment.name);

    await reportEvent({
      userId: sessionUser.id,
      eventType: "view_competition_detail",
      targetType: "competition",
      targetId: competition.id,
      sourcePage: "/api/competitions/[id]",
      referrer: request.headers.get("referer"),
      metadata: {
        status: competition.status,
        category: competition.category,
      },
    });

    return json({
      competition: toCompetitionDetailPayload(competition, publicAttachmentNames),
    });
  } catch (error) {
    await reportApiError(error, {
      scope: "api:competitions:detail",
      request,
      statusCode: 500,
    });
    return json(
      { message: "加载比赛详情失败，请稍后重试。" },
      { status: 500 },
    );
  }
}
