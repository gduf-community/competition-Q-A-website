import { NextResponse } from "next/server";

import { canAccessDashboard } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { maskIp } from "@/lib/security/ip-utils";
import { getSituationMap } from "@/server/repositories/security-situation-repository";

export const dynamic = "force-dynamic";

export async function GET() {
  const sessionUser = await getSessionUser();
  if (!canAccessDashboard(sessionUser.role)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  try {
    const payload = await getSituationMap();
    return NextResponse.json({
      points: payload.points.map((item) => ({
        ...item,
        maskedIp: maskIp(item.ip),
      })),
      stats: payload.stats,
    });
  } catch (error) {
    console.error("[admin/security/situation/map] failed:", error);
    return NextResponse.json({ message: "读取地图聚合数据失败" }, { status: 500 });
  }
}
