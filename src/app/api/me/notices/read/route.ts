import { NextResponse } from "next/server";
import { z } from "zod";

import { withApiGuard } from "@/lib/security/api-guard";
import {
  listReadNoticeIds,
  markNoticeIdsRead,
} from "@/server/repositories/notice-read-repository";

const bodySchema = z.object({
  noticeIds: z.array(z.string().uuid()).min(1).max(100),
  expectedUserId: z.uuid().optional(),
});

export async function GET(request: Request) {
  return withApiGuard(request, { scope: "api:me:notices:read:list", auth: true }, async ({ sessionUser }) => {
    const noticeIds = await listReadNoticeIds(sessionUser.id!);
    return NextResponse.json({ noticeIds, userId: sessionUser.id });
  });
}

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:me:notices:read:mark",
      auth: true,
      rateLimit: { namespace: "api:me:notices:read:mark", limit: 30, windowMs: 60_000 },
      onError(error) {
        return NextResponse.json(
          { message: error instanceof z.ZodError ? "通知参数不合法。" : "保存已读状态失败。" },
          { status: error instanceof z.ZodError ? 400 : 500 },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const body = bodySchema.parse(await guardedRequest.json());
      if (body.expectedUserId && body.expectedUserId !== sessionUser.id) {
        return NextResponse.json({ message: "登录身份已改变，请刷新后重试。" }, { status: 409 });
      }
      await markNoticeIdsRead(sessionUser.id!, [...new Set(body.noticeIds)]);
      return NextResponse.json({ success: true });
    },
  );
}
