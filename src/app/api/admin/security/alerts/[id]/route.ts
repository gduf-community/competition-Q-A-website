import { NextResponse } from "next/server";

import { canAccessDashboard } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { getSecurityAlertById } from "@/server/repositories/security-repository";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const sessionUser = await getSessionUser();
  if (!canAccessDashboard(sessionUser.role)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  const { id } = await context.params;
  const alert = await getSecurityAlertById(id);
  if (!alert) {
    return NextResponse.json({ message: "告警不存在" }, { status: 404 });
  }
  return NextResponse.json({ alert });
}
