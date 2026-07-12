import { NextResponse } from "next/server";
import { z } from "zod";

import { withApiGuard } from "@/lib/security/api-guard";
import { isMissingRelationError } from "@/lib/db/errors";
import { resolveClientIp } from "@/lib/security/security-event";
import { sanitizePlainText, sanitizeOptionalText } from "@/lib/security/text-sanitize";
import {
  assertCanManageClubContent,
  buildClubPermissionActor,
} from "@/server/permissions/club-permissions";
import {
  createClubContent,
  getManagedClubIdsForUser,
  listClubContents,
} from "@/server/repositories/club-repository";
import { mapClubErrorToStatus } from "@/server/errors/club-errors";
import { createClubContentSchema } from "@/lib/validation/club-content-schema";

const listQuerySchema = z.object({
  type: z
    .enum(["recruitment", "activity", "announcement", "event_summary"])
    .optional(),
  status: z
    .enum([
      "draft",
      "pending_review",
      "published",
      "rejected",
      "archived",
      "offline",
    ])
    .optional(),
});

export async function GET(
  request: Request,
  { params }: { params: Promise<{ clubId: string }> },
) {
  const { clubId } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:me:clubs:contents:list",
      auth: true,
      onError(error) {
        const status = mapClubErrorToStatus(error);
        if (status) {
          return NextResponse.json(
            { message: (error as Error).message },
            { status },
          );
        }
        if (isMissingRelationError(error)) {
          return NextResponse.json({ data: [] });
        }
        return NextResponse.json(
          { message: "获取社团内容失败。" },
          { status: 500 },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const actor = await buildClubPermissionActor(
        sessionUser,
        getManagedClubIdsForUser,
      );
      assertCanManageClubContent(actor, clubId);

      const { searchParams } = new URL(guardedRequest.url);
      const query = listQuerySchema.parse({
        type: searchParams.get("type") ?? undefined,
        status: searchParams.get("status") ?? undefined,
      });

      const contents = await listClubContents(clubId, query.type, query.status);
      return NextResponse.json({ data: contents });
    },
  );
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ clubId: string }> },
) {
  const { clubId } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:me:clubs:contents:create",
      auth: true,
      rateLimit: {
        namespace: "api:me:clubs:contents:create",
        limit: 10,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const status = mapClubErrorToStatus(error);
        if (status) {
          return NextResponse.json(
            { message: (error as Error).message },
            { status },
          );
        }
        if (isMissingRelationError(error)) {
          return NextResponse.json(
            { message: "社团功能尚未就绪，请联系管理员执行数据库迁移。" },
            { status: 503 },
          );
        }
        return NextResponse.json({ message: "创建内容失败。" }, { status: 500 });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const actor = await buildClubPermissionActor(
        sessionUser,
        getManagedClubIdsForUser,
      );
      assertCanManageClubContent(actor, clubId);

      const rawBody = await guardedRequest.json();
      const body = createClubContentSchema.parse(rawBody);

      const content = await createClubContent(
        actor.userId,
        {
          clubId,
          contentType: body.contentType,
          title: sanitizePlainText(body.title, { allowNewline: false }),
          content: body.content ?? "",
          coverImage: body.coverImage ?? null,
          coverImages: body.coverImages,
          recruitmentStartAt:
            "recruitmentStartAt" in body ? body.recruitmentStartAt : undefined,
          recruitmentEndAt:
            "recruitmentEndAt" in body ? body.recruitmentEndAt : undefined,
          registrationUrl:
            "registrationUrl" in body ? body.registrationUrl : undefined,
          eventStartAt: "eventStartAt" in body ? body.eventStartAt : undefined,
          eventEndAt: "eventEndAt" in body ? body.eventEndAt : undefined,
          eventLocation:
            "eventLocation" in body
              ? sanitizeOptionalText(body.eventLocation, {
                  allowNewline: false,
                })
              : undefined,
        },
        {
          ipAddress: resolveClientIp(guardedRequest),
          userAgent: guardedRequest.headers.get("user-agent"),
        },
      );

      return NextResponse.json({ data: content }, { status: 201 });
    },
  );
}
