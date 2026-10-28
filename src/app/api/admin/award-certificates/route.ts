import { NextResponse } from "next/server";

import {
  canAccessDashboard,
  hasGlobalDashboardScope,
  isAdminRole,
} from "@/lib/auth/authorization";
import { withApiGuard } from "@/lib/security/api-guard";
import { isMissingRelationError } from "@/lib/db/errors";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import type { AwardStatus } from "@/lib/contracts/profiles";
import { listAwardsForReview } from "@/server/repositories/award-showcase-repository";

export async function GET(request: Request) {
  return withApiGuard(request, { scope: "api:admin:awards:list", auth: true, requireCurrentAuthorization: true }, async ({ sessionUser }) => {
    try {
      if (!sessionUser.id || !canAccessDashboard(sessionUser)) {
        return NextResponse.json({ message: "无权访问。" }, { status: 403 });
      }

      const { searchParams } = new URL(request.url);
      const statusParam = searchParams.get("status") as AwardStatus | null;
      const validStatuses: AwardStatus[] = ["pending", "approved", "rejected"];
      const statusFilter =
        statusParam && validStatuses.includes(statusParam)
          ? statusParam
          : undefined;

      const awards = await listAwardsForReview({
        status: statusFilter,
        allowedCompetitionIds: hasGlobalDashboardScope(sessionUser)
          ? undefined
          : sessionUser.scopedCompetitionIds,
      });

      return jsonWithPrivateNoStore({
        data: awards,
        permissions: {
          canManage: isAdminRole(sessionUser),
        },
      });
    } catch (error) {
      if (isMissingRelationError(error)) {
        return jsonWithPrivateNoStore({ data: [] });
      }
      console.error("[admin/award-certificates:GET]", error);
      return NextResponse.json(
        { message: "获取奖状列表失败。" },
        { status: 500 },
      );
    }
  });
}
