import { NextResponse } from "next/server";
import { z } from "zod";

import { reportApiError, reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { secureResponse } from "@/lib/security/response-headers";
import { getNoticeById } from "@/server/repositories/notice-repository";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const notice = await getNoticeById(id, { summary: true });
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
    // Navigation/prefetch never writes read state or click events. Explicit
    // read actions use the existing CSRF-protected POST /api/me/notices/read.
    return secureResponse(NextResponse.redirect(new URL(destination, request.url)), "privateNoStore");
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

// Only an explicit browser interaction records a click. GET/HEAD remain safe
// for prefetch and cross-site navigation; the destination comes from the DB.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withApiGuard(request, {
    scope: "api:notices:open:click",
    rateLimit: { namespace: "api:notices:open:click", limit: 30, windowMs: 60_000 },
  }, async ({ sessionUser }) => {
    const parsed = z.string().uuid().safeParse((await params).id);
    if (!parsed.success) {
      return NextResponse.json({ message: "通知参数不合法。" }, { status: 400 });
    }
    // The BFF may forward an empty stream for a body-less POST. Inspect at most
    // one chunk and cancel immediately if any body is supplied; never buffer it.
    if (request.body) {
      const reader = request.body.getReader();
      try {
        if (!(await reader.read()).done) {
          await reader.cancel();
          return NextResponse.json({ message: "此操作不接受请求正文。" }, { status: 400 });
        }
      } finally {
        reader.releaseLock();
      }
    }
    const notice = await getNoticeById(parsed.data, { summary: true });
    if (!notice || notice.status !== "published" || !notice.competitionId ||
      (notice.expiresAt && new Date(notice.expiresAt).getTime() <= Date.now())) {
      return NextResponse.json({ message: "通知不存在。" }, { status: 404 });
    }
    await reportEvent({
      userId: sessionUser.id ?? null,
      eventType: "click_notification_competition",
      targetType: "notice",
      targetId: notice.id,
      sourcePage: "/notifications",
      metadata: { competitionId: notice.competitionId },
    });
    return NextResponse.json({ success: true });
  });
}
