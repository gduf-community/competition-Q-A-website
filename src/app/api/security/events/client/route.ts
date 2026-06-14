import { NextResponse } from "next/server";
import { z } from "zod";

import { withApiGuard } from "@/lib/security/api-guard";
import { safeEmitSecurityEventFromRequest } from "@/lib/security/security-event";

const bodySchema = z.object({
  eventType: z.enum([
    "security.client.devtools_detected",
    "security.client.sensitive_action_debug_context",
  ]),
  severity: z.enum(["low", "medium", "high"]).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:security:events:client",
      rateLimit: {
        namespace: "api:security:events:client",
        limit: 20,
        windowMs: 60_000,
        message: "客户端安全事件上报过于频繁，请稍后重试。",
      },
      onError(error) {
        if (error instanceof z.ZodError) {
          const message = error.issues.map((item) => item.message).join("，");
          return NextResponse.json({ message }, { status: 400 });
        }

        console.error("[security/events/client] failed:", error);
        return NextResponse.json(
          { message: "上报安全事件失败，请稍后重试。" },
          { status: 500 },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const body = bodySchema.parse(await guardedRequest.json());

      await safeEmitSecurityEventFromRequest(guardedRequest, {
        source: "client",
        eventType: body.eventType,
        severity: body.severity ?? "low",
        userId: sessionUser.id ?? null,
        metadata: body.metadata ?? {},
        raw: {},
      });

      return NextResponse.json({ ok: true }, { status: 202 });
    },
  );
}
