import { NextResponse } from "next/server";

import { getSessionUser } from "@/lib/auth/session";
import { canAccessDashboard } from "@/lib/auth/authorization";
import { isMissingRelationError } from "@/lib/db/errors";
import {
  listAwardsForReview,
  type AwardStatus,
} from "@/server/repositories/award-showcase-repository";

export async function GET(request: Request) {
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser.id || !canAccessDashboard(sessionUser)) {
      return NextResponse.json({ message: "无权限。" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const statusParam = searchParams.get("status") as AwardStatus | null;
    const validStatuses: AwardStatus[] = ["pending", "approved", "rejected"];
    const statusFilter =
      statusParam && validStatuses.includes(statusParam)
        ? statusParam
        : undefined;

    const awards = await listAwardsForReview(statusFilter);
    return NextResponse.json({ data: awards });
  } catch (error) {
    if (isMissingRelationError(error)) {
      return NextResponse.json({ data: [] });
    }
    console.error("[admin/award-certificates:GET]", error);
    return NextResponse.json({ message: "获取奖状列表失败。" }, { status: 500 });
  }
}
