import { createNoticeService, NoticeMutationError } from "@/server/services/notice-service";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  canAccessDashboard,
  hasGlobalDashboardScope,
  isContentManagerRole,
  isSuperAdminRole,
} from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import {
  getMissingRelationSetupMessage,
  isDrizzleQueryError,
} from "@/lib/db/errors";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { listCompetitions } from "@/server/repositories/competition-repository";
import { listNotices } from "@/server/repositories/notice-repository";

const createNoticeSchema = z.object({
  competitionId: z.string().trim().min(1).nullable(),
  title: z.string().trim().min(2).max(255),
  content: z.string().trim().min(1),
  status: z.enum(["draft", "published", "withdrawn"]),
});

export async function GET() {
  try {
    const sessionUser = await getSessionUser();
    if (!canAccessDashboard(sessionUser)) {
      return NextResponse.json({ message: "Forbidden." }, { status: 403 });
    }

    const [notices, competitions] = await Promise.all([
      listNotices(),
      listCompetitions(),
    ]);
    const scopedCompetitionIds =
      isSuperAdminRole(sessionUser)
        ? null
        : new Set(sessionUser.scopedCompetitionIds);
    const visibleNotices =
      scopedCompetitionIds === null
        ? notices
        : notices.filter((item) => item.competitionId && scopedCompetitionIds.has(item.competitionId));
    const visibleCompetitions =
      scopedCompetitionIds === null
        ? competitions
        : competitions.filter((item) => scopedCompetitionIds.has(item.id));

    return jsonWithPrivateNoStore({
      notices: visibleNotices,
      competitions: visibleCompetitions.map((item) => ({
        id: item.id,
        title: item.title,
      })),
      canManageGlobal:
        isContentManagerRole(sessionUser) && hasGlobalDashboardScope(sessionUser),
    });
  } catch (error) {
    console.error("[admin/notices] list failed:", error);
    const setupMessage = getMissingRelationSetupMessage(
      error,
      "competition_notice",
      "通知",
    );
    if (setupMessage) {
      return NextResponse.json({ message: setupMessage }, { status: 503 });
    }
    return NextResponse.json(
      { message: "加载通知失败，请稍后重试。" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:notices:create",
      auth: true,
      rateLimit: {
        namespace: "api:admin:notices:create",
        limit: 20,
        windowMs: 60_000,
        message: "创建通知操作过于频繁，请稍后再试。",
      },
      permission(sessionUser) {
        if (!isContentManagerRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
        if (error instanceof NoticeMutationError) return NextResponse.json({ message: error.message }, { status: error.status });
        const setupMessage = getMissingRelationSetupMessage(
          error,
          "competition_notice",
          "通知",
        );
        if (setupMessage) {
          return NextResponse.json({ message: setupMessage }, { status: 503 });
        }

        const message =
          error instanceof Error && !isDrizzleQueryError(error)
            ? error.message
            : "创建通知失败，请稍后重试。";
        return NextResponse.json({ message }, { status: 400 });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const body = createNoticeSchema.parse(await guardedRequest.json());
      const notice = await createNoticeService(body, sessionUser);

      return NextResponse.json({ notice }, { status: 201 });
    },
  );
}
