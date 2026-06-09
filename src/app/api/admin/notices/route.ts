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
import { createCsrfErrorResponse } from "@/lib/security/api-guard";
import {
  extractPlainTextFromHtml,
  sanitizeRichTextHtml,
} from "@/lib/security/html-sanitize";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { assertCanEditCompetitionContent } from "@/server/permissions/competition-permissions";
import { listCompetitions } from "@/server/repositories/competition-repository";
import { createNotice, listNotices } from "@/server/repositories/notice-repository";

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

    return NextResponse.json({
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
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!isContentManagerRole(sessionUser)) {
      return NextResponse.json({ message: "Forbidden." }, { status: 403 });
    }

    const body = createNoticeSchema.parse(await request.json());
    const sanitizedContent = sanitizeRichTextHtml(body.content);
    if (extractPlainTextFromHtml(sanitizedContent).length === 0) {
      return NextResponse.json({ message: "通知内容不能为空" }, { status: 400 });
    }
    if (body.competitionId) {
      assertCanEditCompetitionContent(
        {
          role: sessionUser.role,
          scopedCompetitionIds: sessionUser.scopedCompetitionIds,
        },
        body.competitionId,
      );
    } else if (!hasGlobalDashboardScope(sessionUser)) {
      return NextResponse.json(
        { message: "当前角色无权发布全站通知" },
        { status: 403 },
      );
    }

    const notice = await createNotice({
      competitionId: body.competitionId,
      title: sanitizePlainText(body.title, { allowNewline: false }),
      content: sanitizedContent,
      status: body.status,
      operatorUserId: sessionUser.id,
    });

    return NextResponse.json({ notice }, { status: 201 });
  } catch (error) {
    const csrfResponse = createCsrfErrorResponse(error);
    if (csrfResponse) {
      return csrfResponse;
    }
    console.error("[admin/notices] create failed:", error);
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
  }
}
