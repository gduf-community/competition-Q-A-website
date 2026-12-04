import { NextResponse } from "next/server";

import { canAccessDashboard, hasGlobalDashboardScope } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { getAdminDashboardData } from "@/server/repositories/observability-repository";

export async function GET() {
  const sessionUser = await getSessionUser({ requireCurrentAuthorization: true });
  if (!sessionUser.id) return NextResponse.json({ message: "Unauthorized." }, { status: 401 });
  if (!canAccessDashboard(sessionUser)) return NextResponse.json({ message: "Forbidden." }, { status: 403 });
  return jsonWithPrivateNoStore(await getAdminDashboardData(
    hasGlobalDashboardScope(sessionUser) ? null : sessionUser.scopedCompetitionIds,
  ));
}
