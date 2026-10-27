import { NextResponse } from "next/server";

import { isMissingRelationError } from "@/lib/db/errors";
import { withApiGuard } from "@/lib/security/api-guard";
import { searchAwardMemberCandidates } from "@/server/repositories/award-showcase-repository";

export async function GET(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:me:award-certificates:member-search",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:me:award-certificates:member-search",
        limit: 30,
        windowMs: 60_000,
        message: "成员查找过于频繁，请稍后再试。",
      },
      onError(error) {
        if (isMissingRelationError(error)) {
          return NextResponse.json(
            { message: "奖状功能尚未就绪，请联系管理员执行数据库迁移。" },
            { status: 503 },
          );
        }
        return NextResponse.json(
          { message: "查找成员失败，请稍后重试。" },
          { status: 500 },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { searchParams } = new URL(guardedRequest.url);
      const query = (searchParams.get("q") ?? "").trim().slice(0, 120);
      if (!query) {
        return NextResponse.json({ users: [] });
      }

      const users = await searchAwardMemberCandidates(query, [
        sessionUser.id!,
      ]);
      return NextResponse.json({ users });
    },
  );
}
