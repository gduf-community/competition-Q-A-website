import { NextResponse } from "next/server";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { getSituationOverview } from "@/server/repositories/security-situation-repository";

export const dynamic = "force-dynamic";

export async function GET() {
  const sessionUser = await getSessionUser();
  if (!canManageSecurityCenter(sessionUser)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  try {
    const payload = await getSituationOverview();
    return jsonWithPrivateNoStore(payload);
  } catch (error) {
    console.error("[admin/security/situation/overview] failed:", error);
    return NextResponse.json({ message: "读取态势感知总览失败" }, { status: 500 });
  }
}
