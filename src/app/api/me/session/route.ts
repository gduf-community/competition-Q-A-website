import { withPublicReadTiming } from "@/lib/server/public-read-timing";
import { NextResponse } from "next/server";

import { withApiGuard } from "@/lib/security/api-guard";
import { getSessionCapabilities } from "@/lib/auth/session-capabilities";

export async function GET(request: Request) {
  return withPublicReadTiming(request, "session", (timedRequest) => withApiGuard(timedRequest, {
    scope: "api:me:session", auth: true, requireCurrentAuthorization: true, includeStudentNo: true,
  }, async ({ sessionUser }) => NextResponse.json({
    user: {
      id: sessionUser.id,
      name: sessionUser.name,
      email: sessionUser.email ?? "",
      studentNo: sessionUser.studentNo ?? null,
      image: null,
      role: sessionUser.role,
      roles: sessionUser.roles,
      scopedCompetitionIds: sessionUser.scopedCompetitionIds,
      scopedClubSlugs: sessionUser.scopedClubSlugs,
      capabilities: getSessionCapabilities(sessionUser),
    },
  })));
}
