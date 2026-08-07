import { NextResponse } from "next/server";

import { withApiGuard } from "@/lib/security/api-guard";
import { resolveClientIp } from "@/lib/security/security-event";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { assertCanReviewClubContent } from "@/server/permissions/club-permissions";
import { reviewClubContent } from "@/server/repositories/club-repository";
import { createClubErrorHandler } from "@/server/errors/club-errors";
import { reviewActionSchema } from "@/lib/validation/club-content-schema";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:admin:clubs:contents:review",
      auth: true,
      permission: (sessionUser) => assertCanReviewClubContent(sessionUser),
      rateLimit: {
        namespace: "api:admin:clubs:contents:review",
        limit: 30,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
            onError: createClubErrorHandler("审核操作失败。"),
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const rawBody = await guardedRequest.json();
      const body = reviewActionSchema.parse(rawBody);

      await reviewClubContent(
        id,
        body.action,
        sessionUser.id!,
        body.comment
          ? sanitizePlainText(body.comment, { allowNewline: true })
          : undefined,
        {
          ipAddress: resolveClientIp(guardedRequest),
          userAgent: guardedRequest.headers.get("user-agent"),
          operatorName: sessionUser.name ?? null,
        },
      );

      return jsonWithPrivateNoStore({
        data: {
          id,
          status: body.action === "approve" ? "published" : "rejected",
        },
      });
    },
  );
}
