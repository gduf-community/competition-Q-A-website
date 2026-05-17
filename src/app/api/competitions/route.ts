import { NextResponse } from "next/server";

import { listCompetitions } from "@/server/repositories/competition-repository";

function toPublicCompetitionPayload(
  competition: Awaited<ReturnType<typeof listCompetitions>>[number],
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

export async function GET() {
  const competitions = await listCompetitions();
  // Public endpoint: do not expose draft competitions.
  const visibleCompetitions = competitions.filter(
    (competition) => competition.status !== "draft",
  );
  return NextResponse.json({
    competitions: visibleCompetitions.map(toPublicCompetitionPayload),
  });
}

