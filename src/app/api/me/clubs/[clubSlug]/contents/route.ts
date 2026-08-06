<<<<<<< HEAD
import { z } from "zod";
import { NextResponse } from "next/server";
=======
>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822
import { clubsData } from "@/lib/data/clubs";
import { withApiGuard } from "@/lib/security/api-guard";
import { resolveClientIp } from "@/lib/security/security-event";
import { sanitizePlainText, sanitizeOptionalText } from "@/lib/security/text-sanitize";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import {
  assertCanManageClubContent,
  buildClubPermissionActor,
} from "@/server/permissions/club-permissions";
import {
  createClubContent,
  getManagedClubSlugsForUser,
  listClubContents,
} from "@/server/repositories/club-repository";
import { createClubErrorHandler } from "@/server/errors/club-errors";
import { createClubContentSchema } from "@/lib/validation/club-content-schema";

const listQuerySchema = z.object({
  type: z
    .enum(["recruitment", "activity", "announcement", "event_summary"])
    .optional(),
  status: z
    .enum(["draft", "pending_review", "published", "rejected", "archived", "offline"])
    .optional(),
});

<<<<<<< HEAD

=======
function onClubError(error: unknown, fallbackMessage: string) {
  return createClubErrorHandler(fallbackMessage)(error);
}
>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822

export async function GET(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string }> },
) {
  const { clubSlug } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:me:clubs:contents:list",
      auth: true,
<<<<<<< HEAD
      onError: createClubErrorHandler("获取社团内容失败。"),
=======
      onError: (error) => onClubError(error, "获取社团内容失败。"),
>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const actor = await buildClubPermissionActor(
        sessionUser,
        getManagedClubSlugsForUser,
      );
      assertCanManageClubContent(actor, clubSlug);

      const { searchParams } = new URL(guardedRequest.url);
      const query = listQuerySchema.parse({
        type: searchParams.get("type") ?? undefined,
        status: searchParams.get("status") ?? undefined,
      });

      const contents = await listClubContents(clubSlug, query.type, query.status);
      return jsonWithPrivateNoStore({ data: contents });
    },
  );
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string }> },
) {
  const { clubSlug } = await params;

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
<<<<<<< HEAD
      onError: createClubErrorHandler("创建内容失败。"),
=======
      onError: (error) => onClubError(error, "创建内容失败。"),
>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822
    },
    async ({ request: guardedRequest, sessionUser }) => {
      // 校验 slug 属于固定社团
      const club = clubsData.find((c) => c.id === clubSlug);
      if (!club) {
        return NextResponse.json({ message: "社团不存在。" }, { status: 404 });
      }

      const actor = await buildClubPermissionActor(
        sessionUser,
        getManagedClubSlugsForUser,
      );
      assertCanManageClubContent(actor, clubSlug);

      const rawBody = await guardedRequest.json();
      const body = createClubContentSchema.parse(rawBody);

      const content = await createClubContent(
        actor.userId,
        {
          clubSlug,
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
              ? sanitizeOptionalText(body.eventLocation, { allowNewline: false })
              : undefined,
        },
        {
          ipAddress: resolveClientIp(guardedRequest),
          userAgent: guardedRequest.headers.get("user-agent"),
          operatorName: sessionUser.name ?? null,
        },
      );

      return jsonWithPrivateNoStore({ data: content }, { status: 201 });
    },
  );
}
