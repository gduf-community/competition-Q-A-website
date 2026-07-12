import { NextResponse } from "next/server";

import { reportApiError, reportEvent } from "@/lib/server/observability";
import { getSessionUser } from "@/lib/auth/session";
import { markNoticeIdsRead } from "@/server/repositories/notice-read-repository";
import { getNoticeById } from "@/server/repositories/notice-repository";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const notice = await getNoticeById(id);
    if (
      !notice ||
      notice.status !== "published" ||
      (notice.expiresAt && new Date(notice.expiresAt).getTime() <= Date.now())
    ) {
      return NextResponse.json({ message: "通知不存在。" }, { status: 404 });
    }

    const destination = notice.competitionId
      ? `/competitions/${notice.competitionId}`
      : "/notifications";
    const sessionUser = await getSessionUser();
    if (sessionUser.id) {
      await markNoticeIdsRead(sessionUser.id, [notice.id]);
    }

    await reportEvent({
      eventType: "click_notification_competition",
      userId: sessionUser.id ?? null,
      targetType: "notice",
      targetId: notice.id,
      sourcePage: "/api/notices/[id]/open",
      referrer: request.headers.get("referer"),
      metadata: {
        competitionId: notice.competitionId,
        deliveryScope: notice.deliveryScope,
        priority: notice.priority,
      },
    });

    return NextResponse.redirect(new URL(destination, request.url));
  } catch (error) {
    await reportApiError(error, {
      scope: "api:notices:open",
      request,
      statusCode: 500,
    });
    return NextResponse.json(
      { message: "跳转通知关联页面失败，请稍后重试。" },
      { status: 500 },
    );
  }
}
