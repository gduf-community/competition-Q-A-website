import { NextResponse } from "next/server";

import { withApiGuard } from "@/lib/security/api-guard";
<<<<<<< HEAD
=======
import { isMissingRelationError } from "@/lib/db/errors";
>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822
import { resolveClientIp } from "@/lib/security/security-event";
import { sanitizeOptionalText, sanitizePlainText } from "@/lib/security/text-sanitize";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import {
  assertCanEditContent,
  assertCanManageClubContent,
  buildClubPermissionActor,
} from "@/server/permissions/club-permissions";
import {
  deleteClubContent,
  getClubContentById,
  getManagedClubSlugsForUser,
  updateClubContent,
} from "@/server/repositories/club-repository";
<<<<<<< HEAD
import { ClubNotFoundError, createClubErrorHandler } from "@/server/errors/club-errors";
import { getUpdateClubContentSchema, assertMergedActivityTimeWindow, assertMergedRecruitmentTimeWindow } from "@/lib/validation/club-content-schema";

=======
import { ClubNotFoundError, mapClubErrorToStatus } from "@/server/errors/club-errors";
import { getUpdateClubContentSchema, assertMergedActivityTimeWindow, assertMergedRecruitmentTimeWindow } from "@/lib/validation/club-content-schema";

function onClubError(error: unknown, fallbackMessage: string) {
  const status = mapClubErrorToStatus(error);
  if (status) {
    return NextResponse.json({ message: (error as Error).message }, { status });
  }
  if (isMissingRelationError(error)) {
    return NextResponse.json(
      { message: "社团功能尚未就绪，请联系管理员执行数据库迁移。" },
      { status: 503 },
    );
  }
  return NextResponse.json({ message: fallbackMessage }, { status: 500 });
}

>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822
export async function GET(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string; id: string }> },
) {
  const { clubSlug, id } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:me:clubs:contents:get",
      auth: true,
<<<<<<< HEAD
      onError: createClubErrorHandler("获取内容失败。"),
=======
      onError: (error) => onClubError(error, "获取内容失败。"),
>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822
    },
    async ({ sessionUser }) => {
      const actor = await buildClubPermissionActor(
        sessionUser,
        getManagedClubSlugsForUser,
      );
      assertCanManageClubContent(actor, clubSlug);

      const content = await getClubContentById(id);
      if (!content || content.clubSlug !== clubSlug) {
        throw new ClubNotFoundError("内容不存在。");
      }
      return jsonWithPrivateNoStore({ data: content });
    },
  );
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string; id: string }> },
) {
  const { clubSlug, id } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:me:clubs:contents:update",
      auth: true,
      rateLimit: {
        namespace: "api:me:clubs:contents:update",
        limit: 20,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
<<<<<<< HEAD
      onError: createClubErrorHandler("更新内容失败。"),
=======
      onError: (error) => onClubError(error, "更新内容失败。"),
>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const actor = await buildClubPermissionActor(
        sessionUser,
        getManagedClubSlugsForUser,
      );

      const existing = await getClubContentById(id);
      if (!existing) throw new ClubNotFoundError("内容不存在。");

      assertCanEditContent(actor, existing, clubSlug);

      // contentType 创建后不可变更，按现有内容的类型选取对应的局部 Schema，
      // 这样公告/往期活动就无法写入招新的 registrationUrl，活动也无法写入招新时间等专属字段。
      const schema = getUpdateClubContentSchema(existing.contentType);
      const body = schema.parse(await guardedRequest.json()) as {
        title?: string;
        content?: string;
        coverImage?: string | null;
        coverImages?: string[];
        recruitmentStartAt?: string | null;
        recruitmentEndAt?: string | null;
        registrationUrl?: string | null;
        eventStartAt?: string | null;
        eventEndAt?: string | null;
        eventLocation?: string | null;
      };

      if (existing.contentType === "recruitment") {
        assertMergedRecruitmentTimeWindow(existing, body);
      } else if (existing.contentType === "activity") {
        assertMergedActivityTimeWindow(existing, body);
      }

      const updated = await updateClubContent(
        id,
        actor.userId,
        {
          title:
            body.title !== undefined
              ? sanitizePlainText(body.title, { allowNewline: false })
              : undefined,
          content: body.content,
          coverImage: body.coverImage,
          coverImages: body.coverImages,
          recruitmentStartAt: body.recruitmentStartAt,
          recruitmentEndAt: body.recruitmentEndAt,
          registrationUrl: body.registrationUrl,
          eventStartAt: body.eventStartAt,
          eventEndAt: body.eventEndAt,
          eventLocation:
            body.eventLocation !== undefined
              ? sanitizeOptionalText(body.eventLocation, { allowNewline: false })
              : undefined,
        },
        {
          ipAddress: resolveClientIp(guardedRequest),
          userAgent: guardedRequest.headers.get("user-agent"),
          operatorName: sessionUser.name ?? null,
        },
      );

      return jsonWithPrivateNoStore({ data: updated });
    },
  );
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string; id: string }> },
) {
  const { clubSlug, id } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:me:clubs:contents:delete",
      auth: true,
      rateLimit: {
        namespace: "api:me:clubs:contents:delete",
        limit: 10,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
<<<<<<< HEAD
      onError: createClubErrorHandler("删除内容失败。"),
=======
      onError: (error) => onClubError(error, "删除内容失败。"),
>>>>>>> ee84ca287294dd12ab11bc23600868bd28b01822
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

      await deleteClubContent(id, actor.userId, {
        ipAddress: resolveClientIp(guardedRequest),
        userAgent: guardedRequest.headers.get("user-agent"),
        operatorName: sessionUser.name ?? null,
      });

      return jsonWithPrivateNoStore({ data: { id } });
    },
  );
}
