import { NextResponse } from "next/server";

import { withApiGuard } from "@/lib/security/api-guard";
import { resolveClientIp } from "@/lib/security/security-event";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import {
  assertCanManageClubContent,
  buildClubPermissionActor,
} from "@/server/permissions/club-permissions";
import {
  getClubContentById,
  getManagedClubSlugsForUser,
  offlineClubContent,
} from "@/server/repositories/club-repository";
import { createClubErrorHandler } from "@/server/errors/club-errors";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string; id: string }> },
) {
  const { clubSlug, id } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:me:clubs:contents:offline",
      auth: true,
      rateLimit: {
        namespace: "api:me:clubs:contents:offline",
        limit: 20,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError: createClubErrorHandler("下线内容失败。"),
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const actor = await buildClubPermissionActor(
        sessionUser,
        getManagedClubSlugsForUser,
      );

      const existing = await getClubContentById(id);
      if (!existing || existing.clubSlug !== clubSlug) {
        throw new ClubNotFoundError("内容不存在。");
      }
      assertCanManageClubContent(actor, clubSlug);

      await offlineClubContent(id, actor.userId, {
        ipAddress: resolveClientIp(guardedRequest),
        userAgent: guardedRequest.headers.get("user-agent"),
        operatorName: sessionUser.name ?? null,
      });

      return jsonWithPrivateNoStore({ data: { id, status: "offline" } });
    },
  );
}

