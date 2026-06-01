import { NextResponse } from "next/server";
import { z } from "zod";

import { getSessionUser } from "@/lib/auth/session";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import {
  enforceRateLimit,
  RateLimitExceededError,
  resolveRateLimitClientKey,
} from "@/lib/security/rate-limit";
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
  try {
    assertSameOrigin(request);

    const body = bodySchema.parse(await request.json());
    const sessionUser = await getSessionUser();

    const rateLimitKey = resolveRateLimitClientKey(request, sessionUser.id);
    await enforceRateLimit({
      namespace: "api:security:events:client",
      key: rateLimitKey,
      limit: 20,
      windowMs: 60_000,
      message: "客户端安全事件上报过于频繁，请稍后重试。",
    });

    await safeEmitSecurityEventFromRequest(request, {
      source: "client",
      eventType: body.eventType,
      severity: body.severity ?? "low",
      userId: sessionUser.id ?? null,
      metadata: body.metadata ?? {},
      raw: {},
    });

    return NextResponse.json({ ok: true }, { status: 202 });
  } catch (error) {
    if (error instanceof RateLimitExceededError) {
      return NextResponse.json(
        { message: error.message },
        {
          status: 429,
          headers: { "Retry-After": String(error.retryAfterSeconds) },
        },
      );
    }
    if (error instanceof z.ZodError) {
      const message = error.issues.map((item) => item.message).join("；");
      return NextResponse.json({ message }, { status: 400 });
    }
    console.error("[security/events/client] failed:", error);
    return NextResponse.json({ message: "上报安全事件失败" }, { status: 500 });
  }
}
