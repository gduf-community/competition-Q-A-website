import { NextResponse } from "next/server";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { createCsrfErrorResponse } from "@/lib/security/api-guard";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { safeEmitSecurityEventFromRequest } from "@/lib/security/security-event";
import { updateSecurityAlertStatus } from "@/server/repositories/security-repository";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOrigin(request);
  } catch (error) {
    return (
      createCsrfErrorResponse(error) ??
      NextResponse.json({ message: "Invalid request origin." }, { status: 403 })
    );
  }

  const sessionUser = await getSessionUser();
  if (!canManageSecurityCenter(sessionUser)) {
    return NextResponse.json({ message: "无权执行该操作" }, { status: 403 });
  }

  const { id } = await context.params;
  const alert = await updateSecurityAlertStatus({
    id,
    status: "resolved",
    actorUserId: sessionUser.id ?? null,
  });

  if (!alert) {
    return NextResponse.json({ message: "告警不存在" }, { status: 404 });
  }

  await safeEmitSecurityEventFromRequest(request, {
    source: "admin",
    eventType: "security.alert.resolve",
    severity: "medium",
    userId: sessionUser.id ?? null,
    metadata: {
      alertId: id,
      actorRole: sessionUser.role,
    },
  });

  return NextResponse.json({ alert });
}
