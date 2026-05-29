import { NextResponse } from "next/server";

import { getCompetitionById } from "@/server/repositories/competition-repository";

function toPublicCompetitionPayload(
  competition: NonNullable<Awaited<ReturnType<typeof getCompetitionById>>>,
) {
  return {
    id: competition.id,
    title: competition.title,
    category: competition.category,
    status: competition.status,
    summary: competition.summary,
    department: competition.department,
    registrationMode: competition.registrationMode,
    maxTeamSize: competition.maxTeamSize,
    registrationWindow: competition.registrationWindow,
    eventWindow: competition.eventWindow,
    location: competition.location,
    coverLabel: competition.coverLabel,
    description: competition.description,
    highlights: competition.highlights,
    timeline: competition.timeline,
    faqs: competition.faqs,
    attachments: competition.attachments,
    relatedQuestions: competition.relatedQuestions,
    officialUrl: competition.officialUrl,
    wechatArticleUrl: competition.wechatArticleUrl,
    ctaType: competition.ctaType,
    ctaLabelOverride: competition.ctaLabelOverride,
  };
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const competition = await getCompetitionById(id);
  if (!competition || competition.status === "draft") {
    return NextResponse.json({ message: "比赛不存在" }, { status: 404 });
  }
  return NextResponse.json({ competition: toPublicCompetitionPayload(competition) });
}

