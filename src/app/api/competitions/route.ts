import { NextResponse } from "next/server";

import { listCompetitions } from "@/server/repositories/competition-repository";

export async function GET() {
  const competitions = await listCompetitions();
  // Public endpoint: do not expose draft competitions.
  const visibleCompetitions = competitions.filter(
    (competition) => competition.status !== "draft",
  );
  return NextResponse.json({ competitions: visibleCompetitions });
}

