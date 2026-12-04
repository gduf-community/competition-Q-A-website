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
import { listCompetitionOptions } from "@/server/repositories/competition-repository";
import { getNoticeById, listNoticeSummaries } from "@/server/repositories/notice-repository";

const createNoticeSchema = z.object({
  competitionId: z.string().trim().min(1).nullable(),
  title: z.string().trim().min(2).max(255),
  content: z.string().trim().min(1),
  status: z.enum(["draft", "published", "withdrawn"]),
});

export async function GET(request: Request) {
  try {
    const sessionUser = await getSessionUser({ requireCurrentAuthorization: true });
    if (!canAccessDashboard(sessionUser)) {
      return NextResponse.json({ message: "Forbidden." }, { status: 403 });
    }

    const scopedCompetitionIds =
      isSuperAdminRole(sessionUser)
        ? null
        : sessionUser.scopedCompetitionIds;
    const id = new URL(request.url).searchParams.get("id");
    if (id !== null) {
      if (!z.uuid().safeParse(id).success) return jsonWithPrivateNoStore({ message: "通知编号不合法。" }, { status: 400 });
      const metadata = await getNoticeById(id, { summary: true });
      if (!metadata || (scopedCompetitionIds !== null && (!metadata.competitionId || !scopedCompetitionIds.includes(metadata.competitionId)))) return jsonWithPrivateNoStore({ message: "通知不存在。" }, { status: 404 });
      const notice = await getNoticeById(id);
      if (!notice || notice.competitionId !== metadata.competitionId) return jsonWithPrivateNoStore({ message: "通知归属已变化，请重试。" }, { status: 409 });
      return jsonWithPrivateNoStore({ notice });
    }
    const [visibleNotices, visibleCompetitions] = await Promise.all([
      listNoticeSummaries(scopedCompetitionIds), listCompetitionOptions(scopedCompetitionIds),
    ]);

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
