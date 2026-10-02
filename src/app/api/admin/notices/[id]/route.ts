import { NextResponse } from "next/server";
import { z } from "zod";

import {
  hasGlobalDashboardScope,
  isContentManagerRole,
} from "@/lib/auth/authorization";
import {
  getMissingRelationSetupMessage,
  isDrizzleQueryError,
} from "@/lib/db/errors";
import { withApiGuard } from "@/lib/security/api-guard";
import {
  extractPlainTextFromHtml,
  sanitizeRichTextHtml,
} from "@/lib/security/html-sanitize";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { assertCanEditCompetitionContent } from "@/server/permissions/competition-permissions";
import {
  deleteNotice,
  getNoticeById,
  updateNotice,
} from "@/server/repositories/notice-repository";

const updateNoticeSchema = z.object({
  competitionId: z.string().trim().min(1).nullable().optional(),
  title: z.string().trim().min(2).max(255).optional(),
  content: z.string().trim().min(1).optional(),
  status: z.enum(["draft", "published", "withdrawn"]).optional(),
});

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:notices:update",
      auth: true,
      rateLimit: {
        namespace: "api:admin:notices:update",
        limit: 20,
        windowMs: 60_000,
        message: "更新通知操作过于频繁，请稍后再试。",
      },
      permission(sessionUser) {
        if (!isContentManagerRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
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
            : "更新通知失败，请稍后重试。";
        return NextResponse.json({ message }, { status: 400 });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await params;
      const current = await getNoticeById(id);
      if (!current) {
        return NextResponse.json({ message: "Notice not found." }, { status: 404 });
      }

      const body = updateNoticeSchema.parse(await guardedRequest.json());
      const sanitizedContent =
        body.content === undefined ? undefined : sanitizeRichTextHtml(body.content);
      if (
        sanitizedContent !== undefined &&
        extractPlainTextFromHtml(sanitizedContent).length === 0
      ) {
        return NextResponse.json({ message: "通知内容不能为空" }, { status: 400 });
      }
      const nextCompetitionId = body.competitionId ?? current.competitionId;
      if (nextCompetitionId) {
        assertCanEditCompetitionContent(
          {
            role: sessionUser.role,
            roles: sessionUser.roles,
            scopedCompetitionIds: sessionUser.scopedCompetitionIds,
          },
          nextCompetitionId,
        );
      } else if (!hasGlobalDashboardScope(sessionUser)) {
        return NextResponse.json(
          { message: "当前角色无权编辑全站通知" },
          { status: 403 },
        );
      }

      const notice = await updateNotice(id, {
        competitionId: body.competitionId,
        title:
          body.title === undefined
            ? undefined
            : sanitizePlainText(body.title, { allowNewline: false }),
        content: sanitizedContent,
        status: body.status,
        operatorUserId: sessionUser.id,
      });

      return NextResponse.json({ notice });
    },
  );
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:notices:delete",
      auth: true,
      rateLimit: {
        namespace: "api:admin:notices:delete",
        limit: 10,
        windowMs: 60_000,
        message: "删除通知操作过于频繁，请稍后再试。",
      },
      permission(sessionUser) {
        if (!isContentManagerRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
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
            : "删除通知失败，请稍后重试。";
        return NextResponse.json({ message }, { status: 400 });
      },
    },
    async ({ sessionUser }) => {
      const { id } = await params;
      const current = await getNoticeById(id);
      if (!current) {
        return NextResponse.json({ message: "Notice not found." }, { status: 404 });
      }

      if (current.competitionId) {
        assertCanEditCompetitionContent(
          {
            role: sessionUser.role,
            roles: sessionUser.roles,
            scopedCompetitionIds: sessionUser.scopedCompetitionIds,
          },
          current.competitionId,
        );
      } else if (!hasGlobalDashboardScope(sessionUser)) {
        return NextResponse.json(
          { message: "当前角色无权删除全站通知" },
          { status: 403 },
        );
      }

      const deleted = await deleteNotice(id);
      if (!deleted) {
        return NextResponse.json({ message: "Notice not found." }, { status: 404 });
      }

      return NextResponse.json({ success: true });
    },
  );
}
