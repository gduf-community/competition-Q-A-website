import { NextResponse } from "next/server";

import { getSessionUser } from "@/lib/auth/session";
import { getSessionCapabilities } from "@/lib/auth/session-capabilities";

export async function GET() {
  const sessionUser = await getSessionUser();
  if (!sessionUser.id) {
    return NextResponse.json({ message: "Unauthorized." }, { status: 401 });
  }

  return NextResponse.json({
    user: {
      id: sessionUser.id,
      name: sessionUser.name,
      email: sessionUser.email ?? "",
      image: null,
      role: sessionUser.role,
      roles: sessionUser.roles,
      scopedCompetitionIds: sessionUser.scopedCompetitionIds,
      scopedClubSlugs: sessionUser.scopedClubSlugs,
      capabilities: getSessionCapabilities(sessionUser),
    },
  });
}
