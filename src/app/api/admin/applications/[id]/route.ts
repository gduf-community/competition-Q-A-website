import { NextResponse } from "next/server";

import {
  canAccessDashboard,
  hasGlobalDashboardScope,
} from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { getApplicationDetailForReview } from "@/server/repositories/application-repository";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const sessionUser = await getSessionUser();
  if (!canAccessDashboard(sessionUser)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  const { id } = await params;
  const detail = await getApplicationDetailForReview(id);

  if (!detail) {
    return NextResponse.json({ message: "报名记录不存在" }, { status: 404 });
  }

  if (
    !hasGlobalDashboardScope(sessionUser) &&
    !sessionUser.scopedCompetitionIds.includes(detail.competitionId)
  ) {
    return NextResponse.json({ message: "无权查看该比赛数据" }, { status: 403 });
  }

  return jsonWithPrivateNoStore({ application: detail });
}
