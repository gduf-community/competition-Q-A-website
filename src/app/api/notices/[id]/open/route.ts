import { NextResponse } from "next/server";

import { reportApiError, reportEvent } from "@/lib/server/observability";
import { getNoticeById } from "@/server/repositories/notice-repository";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const notice = await getNoticeById(id);
    if (!notice || notice.status !== "published") {
      return NextResponse.json({ message: "通知不存在。" }, { status: 404 });
    }

    const destination = notice.competitionId
      ? `/competitions/${notice.competitionId}`
      : "/notifications";

    await reportEvent({
      eventType: "click_notification_competition",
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

