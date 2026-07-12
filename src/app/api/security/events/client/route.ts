import { NextResponse } from "next/server";
import { z } from "zod";

import { withApiGuard } from "@/lib/security/api-guard";
import { safeEmitSecurityEventFromRequest } from "@/lib/security/security-event";

const clientMetadataSchema = z
  .object({
    policy: z.enum(["off", "light", "sensitive"]).optional(),
    detection: z.enum(["viewport_delta", "debugger_delay"]).optional(),
    path: z.string().max(255).optional(),
    tab: z.enum([
      "events",
      "alerts",
      "actions",
      "situation",
      "analytics",
      "dashboard",
      "other",
    ]).optional(),
    ua: z.string().max(255).optional(),
    reportedEventType: z.string().max(120).optional(),
    summary: z.string().max(500).optional(),
  })
  .strict();

const bodySchema = z.object({
  eventType: z.enum([
    "security.client.devtools_detected",
    "security.client.sensitive_action_debug_context",
  ]),
  metadata: clientMetadataSchema.optional().refine(
    (value) => JSON.stringify(value ?? {}).length <= 4096,
    "metadata 过大",
  ),
});

const severityByEventType = {
  "security.client.devtools_detected": "low",
  "security.client.sensitive_action_debug_context": "medium",
} as const;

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
        severity: severityByEventType[body.eventType],
        userId: sessionUser.id ?? null,
        metadata: body.metadata ?? {},
        raw: {},
      });

      return NextResponse.json({ ok: true }, { status: 202 });
    },
  );
}
