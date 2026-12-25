import { NextResponse } from "next/server";
import { applicationRequestSchema } from "@/lib/contracts/applications";
import { applicationErrorResponse } from "./error-response";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { readApplicationJson } from "@/lib/security/application-json";
import { submitApplicationService } from "@/server/services/application-service";

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:applications:submit",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "applications:submit",
        limit: 6,
        windowMs: 60_000,
        message: "报名提交过于频繁，请稍后再试。",
      },
      onError: error => applicationErrorResponse(error, "报名提交失败，请稍后再试。"),
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const input = await readApplicationJson(guardedRequest);
      if (input instanceof Response) return input;
      const body = applicationRequestSchema.parse(input);
      const application = await submitApplicationService(body, sessionUser, guardedRequest.headers.get("Idempotency-Key") ?? undefined);

      await reportEvent({
        userId: sessionUser.id!,
        eventType: "submit_registration",
        targetType: "competition",
        targetId: body.competitionId,
        sourcePage: "/api/applications",
        metadata: {
          mode: body.mode,
        },
      });

      return NextResponse.json({ application }, { status: 201 });
    },
  );
}
