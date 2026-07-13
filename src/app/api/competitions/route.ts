import { NextResponse } from "next/server";

import { reportApiError, reportEvent } from "@/lib/server/observability";
import { listCompetitions } from "@/server/repositories/competition-repository";

function toPublicCompetitionPayload(
  competition: Awaited<ReturnType<typeof listCompetitions>>[number],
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
    maxTeamSize: competition.maxTeamSize,
    maxAdvisors: competition.maxAdvisors,
    registrationStartAt: competition.registrationStartAt,
    registrationEndAt: competition.registrationEndAt,
    eventStartAt: competition.eventStartAt,
    eventEndAt: competition.eventEndAt,
    officialUrl: competition.officialUrl,
    wechatArticleUrl: competition.wechatArticleUrl,
    ctaType: competition.ctaType,
    ctaLabelOverride: competition.ctaLabelOverride,
  };
}

export async function GET(request: Request) {
  try {
    const competitions = await listCompetitions();
    // Public endpoint: do not expose draft or archived competitions.
    const visibleCompetitions = competitions.filter(
      (competition) =>
        competition.status !== "draft" && competition.status !== "archived",
    );

    await reportEvent({
      eventType: "view_competition_list",
      targetType: "competition_list",
      sourcePage: "/api/competitions",
      referrer: request.headers.get("referer"),
      metadata: {
        count: visibleCompetitions.length,
      },
    });

    return NextResponse.json({
      competitions: visibleCompetitions.map(toPublicCompetitionPayload),
    });
  } catch (error) {
    await reportApiError(error, {
      scope: "api:competitions:list",
      request,
      statusCode: 500,
    });
    return NextResponse.json(
      { message: "加载比赛列表失败，请稍后重试。" },
      { status: 500 },
    );
  }
}

