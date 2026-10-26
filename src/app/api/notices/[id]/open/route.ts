import { NextResponse } from "next/server";

import { reportApiError } from "@/lib/server/observability";
import { secureResponse } from "@/lib/security/response-headers";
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
