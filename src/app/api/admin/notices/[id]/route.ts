import { NextResponse } from "next/server";
import { z } from "zod";

import { isContentManagerRole } from "@/lib/auth/authorization";
import {
  getMissingRelationSetupMessage,
  isDrizzleQueryError,
} from "@/lib/db/errors";
import { withApiGuard } from "@/lib/security/api-guard";
import { updateNoticeService, deleteNoticeService, NoticeMutationError } from "@/server/services/notice-service";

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
            : "更新通知失败，请稍后重试。";
        return NextResponse.json({ message }, { status: 400 });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await params;
      const body = updateNoticeSchema.parse(await guardedRequest.json());
      const notice = await updateNoticeService(id, body, sessionUser);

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
            : "删除通知失败，请稍后重试。";
        return NextResponse.json({ message }, { status: 400 });
      },
    },
    async ({ sessionUser }) => {
      const { id } = await params;
      await deleteNoticeService(id, sessionUser);

      return NextResponse.json({ success: true });
    },
  );
}
