import { EmailQuotaExceededError } from "@/lib/server/email/resend-email";
import { EmailConfirmationUnconfirmedError } from "@/lib/server/email/zeabur-email";
import { secureResponse } from "@/lib/security/response-headers";
import { emailCodeResponse } from "@/lib/auth/email-code-response";
import { NextResponse } from "next/server";
import { eq, or } from "drizzle-orm";
import { z } from "zod";

import {
  buildSignupEmailCodeIdentifier,
  createSignupEmailCode,
  resolveSignupEmailCodeDailyLimit,
} from "@/lib/auth/email-verification";
import { persistAndSendEmailCode } from "@/lib/auth/email-code-delivery";
import { resolveDayKeyInTimezone } from "@/lib/auth/password-reset";
import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { users } from "@/lib/db/schema";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { hashEmailLookup } from "@/lib/security/personal-data";
import {
  enforceRateLimit,
  RateLimitExceededError,
} from "@/lib/security/rate-limit";
import { hashSecurityIdentifier, resolveClientIp } from "@/lib/security/security-event";

const sendCodeSchema = z.object({
  email: z.string().trim().toLowerCase().email("请输入有效邮箱"),
});

const SEND_CODE_WINDOW_MS = 60 * 60 * 1000;
const SEND_CODE_EMAIL_COOLDOWN_MS = 60 * 1000;
const SEND_CODE_DAILY_WINDOW_MS = 72 * 60 * 60 * 1000;
const SEND_CODE_DAILY_TIMEZONE = "Asia/Shanghai";

async function logSignupCodeEvent(input: {
  request: Request;
  eventType: "auth.register.code_sent" | "auth.register.code_rejected";
  email?: string;
  reason?: string;
}) {
  const path = new URL(input.request.url).pathname;
  const emailHash = input.email ? hashSecurityIdentifier(input.email) : undefined;

  await reportEvent({
    eventType: input.eventType,
    targetType: "auth",
    targetId: emailHash ?? null,
    sourcePage: path,
    referrer: input.request.headers.get("referer"),
    metadata: {
      method: input.request.method,
      path,
      ip: resolveClientIp(input.request),
      userAgent: input.request.headers.get("user-agent"),
      reason: input.reason,
      emailHash,
    },
  });
}

export async function POST(request: Request) {
  const response = await withApiGuard(
    request,
    {
      scope: "api:auth:register:send-code",
      rateLimit: {
        namespace: "auth:register:send-code:ip",
        limit: 10,
        windowMs: SEND_CODE_WINDOW_MS,
        message: "验证码发送过于频繁，请稍后再试。",
      },
    },
    async ({ request: guardedRequest }) => emailCodeResponse(guardedRequest, async (signal, onStarted) => {
      let deliveryStarted = false;
      try {
        if (!isDatabaseConfigured()) {
          return NextResponse.json(
            { message: "当前环境未配置数据库，暂不可发送验证码" },
            { status: 503 },
          );
        }

        const body = sendCodeSchema.parse(await guardedRequest.json());
        const email = body.email;
        const db = getDb();

        const existingUser = await db.query.users.findFirst({
          where: or(
            eq(users.emailHash, hashEmailLookup(email)),
            eq(users.email, email),
          ),
        });
        if (existingUser) {
          await logSignupCodeEvent({
            request: guardedRequest,
            eventType: "auth.register.code_rejected",
            email,
            reason: "email_exists",
          });
          return NextResponse.json({ message: "该邮箱已注册" }, { status: 409 });
        }

        const dayKey = resolveDayKeyInTimezone(new Date(), SEND_CODE_DAILY_TIMEZONE);
        const dailyLimit = resolveSignupEmailCodeDailyLimit();
        await enforceRateLimit({
          namespace: "auth:register:send-code:email-minute",
          key: email,
          limit: 1,
          windowMs: SEND_CODE_EMAIL_COOLDOWN_MS,
          message: "同一邮箱 1 分钟内只能发送 1 次验证码，请稍后再试。",
        });
        await enforceRateLimit({
          namespace: "auth:register:send-code:email-day",
          key: `${email}:${dayKey}`,
          limit: dailyLimit,
          windowMs: SEND_CODE_DAILY_WINDOW_MS,
          message: `该邮箱今日验证码发送次数已达上限（${dailyLimit} 次）`,
        });

        const { rawCode, tokenHash, expiresAt, expireMinutes } =
          createSignupEmailCode();
        const identifier = buildSignupEmailCodeIdentifier(email);

        await persistAndSendEmailCode({
          confirmation: { signal, onStarted: () => { deliveryStarted = true; onStarted(); } },
          email,
          identifier,
          tokenHash,
          expiresAt,
          subject: "学院竞赛平台注册验证码",
          title: "学院竞赛平台注册验证码",
          intro: "你的注册验证码为：",
          code: rawCode,
          expireMinutes,
        });

        await logSignupCodeEvent({
          request: guardedRequest,
          eventType: "auth.register.code_sent",
          email,
        });

        return NextResponse.json(
          { state: "sent", message: `验证码发出，${expireMinutes} 分钟内有效。请查收邮箱。` },
          { status: 200 },
        );
      } catch (error) {
        if (error instanceof EmailQuotaExceededError) {
          return NextResponse.json({ state: "failed", reason: "email_quota_exceeded",
            message: "邮件服务免费额度已用完，暂时无法发送验证码，请稍后再试；请勿连续重发。" }, { status: 503 });
        }
        if (error instanceof EmailConfirmationUnconfirmedError) {
          console.error("[register/send-code] confirmation unavailable after provider acceptance");
          return NextResponse.json({ state: "unconfirmed", reason: "provider_confirmation_unavailable",
            message: "邮件已提交，暂无法确认是否发出。请查收邮箱；本次验证码保留原有效期，勿立即重发。" }, { status: 502 });
        }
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
          const message = error.issues.map((issue) => issue.message).join("；");
          return NextResponse.json({ message }, { status: 400 });
        }

        console.error("[register/send-code] failed:", error);
        return NextResponse.json(
          deliveryStarted
            ? { state: "unconfirmed", message: "验证码发送结果未确认，邮件仍可能发出。请查收邮箱，勿立即重发；验证码可能已失效。" }
            : { message: "发送验证码失败，请稍后重试" },
          { status: 500 },
        );
      }
    }),
  );
  // The guard sets privateNoStore; restore stream policy after it without dropping security headers.
  return response.headers.get("Content-Type")?.includes("application/x-ndjson")
    ? secureResponse(response, "eventStream") : response;
}
