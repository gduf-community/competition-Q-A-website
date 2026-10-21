import { NextResponse } from "next/server";
import { eq, or } from "drizzle-orm";
import { z } from "zod";

import {
  buildPasswordResetIdentifier,
  createPasswordResetCode,
  resolveDayKeyInTimezone,
  resolveForgotPasswordDailyLimit,
  resolveForgotPasswordDailyLimitTimezone,
} from "@/lib/auth/password-reset";
import { persistAndSendEmailCode } from "@/lib/auth/email-code-delivery";
import { EmailConfirmationUnconfirmedError } from "@/lib/server/email/zeabur-email";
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

const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email("请输入有效邮箱"),
});

const RESET_REQUEST_MESSAGE = "如果该邮箱已注册，请留意查收重置验证码；邮件可能延迟，请勿立即重发。";

const FORGOT_PASSWORD_IP_WINDOW_MS = 60 * 60 * 1000;
const FORGOT_PASSWORD_EMAIL_COOLDOWN_MS = 60 * 1000;
const FORGOT_PASSWORD_DAILY_WINDOW_MS = 72 * 60 * 60 * 1000;

async function logForgotPasswordEvent(input: {
  request: Request;
  eventType:
    | "auth.password_reset.requested"
    | "auth.password_reset.sent"
    | "auth.password_reset.rejected";
  userId?: string | null;
  email?: string;
  reason?: string;
}) {
  const path = new URL(input.request.url).pathname;
  const emailHash = input.email ? hashSecurityIdentifier(input.email) : undefined;

  await reportEvent({
    userId: input.userId ?? null,
    eventType: input.eventType,
    targetType: "auth",
    targetId: input.userId ?? (emailHash ?? null),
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
  return withApiGuard(
    request,
    {
      scope: "api:auth:forgot-password",
      rateLimit: {
        namespace: "auth:forgot-password:ip",
        limit: 20,
        windowMs: FORGOT_PASSWORD_IP_WINDOW_MS,
        message: "找回密码请求过于频繁，请稍后再试。",
      },
    },
    async ({ request: guardedRequest }) => {
      try {
        if (!isDatabaseConfigured()) {
          return NextResponse.json(
            { message: "当前环境未配置数据库，暂不可找回密码" },
            { status: 503 },
          );
        }

        const body = forgotPasswordSchema.parse(await guardedRequest.json());
        const email = body.email;

        await logForgotPasswordEvent({
          request: guardedRequest,
          eventType: "auth.password_reset.requested",
          email,
        });

        const dailyLimit = resolveForgotPasswordDailyLimit();
        const dailyLimitTimezone = resolveForgotPasswordDailyLimitTimezone();
        const dayKey = resolveDayKeyInTimezone(new Date(), dailyLimitTimezone);

        await enforceRateLimit({
          namespace: "auth:forgot-password:email-minute",
          key: email,
          limit: 1,
          windowMs: FORGOT_PASSWORD_EMAIL_COOLDOWN_MS,
          message: "同一邮箱 1 分钟内只能发送 1 次验证码，请稍后再试。",
        });

        try {
          await enforceRateLimit({
            namespace: "auth:forgot-password:email-day",
            key: `${email}:${dayKey}`,
            limit: dailyLimit,
            windowMs: FORGOT_PASSWORD_DAILY_WINDOW_MS,
            message: `该邮箱今日重置验证码发送次数已达上限（${dailyLimit} 次）`,
          });
        } catch (error) {
          if (error instanceof RateLimitExceededError) {
            await logForgotPasswordEvent({
              request: guardedRequest,
              eventType: "auth.password_reset.rejected",
              email,
              reason: "daily_limit",
            });
            return NextResponse.json(
              { message: error.message },
              {
                status: 429,
                headers: { "Retry-After": String(error.retryAfterSeconds) },
              },
            );
          }
          throw error;
        }

        const db = getDb();
        const user = await db.query.users.findFirst({
          where: or(
            eq(users.emailHash, hashEmailLookup(email)),
            eq(users.email, email),
          ),
        });

        // 防止账号枚举：无论用户是否存在，统一返回成功。
        if (!user || !user.passwordHash || user.status !== "active") {
          return NextResponse.json(
            { message: RESET_REQUEST_MESSAGE },
            { status: 200 },
          );
        }

        const { rawCode, tokenHash, expiresAt, expireMinutes } =
          createPasswordResetCode();
        const identifier = buildPasswordResetIdentifier(email);

        try {
          await persistAndSendEmailCode({
            signal: guardedRequest.signal,
            email,
            identifier,
            tokenHash,
            expiresAt,
            subject: "学院竞赛平台重置验证码",
            title: "学院竞赛平台重置验证码",
            intro: "你的重置验证码为：",
            code: rawCode,
            expireMinutes,
          });
        } catch (error) {
          if (error instanceof EmailConfirmationUnconfirmedError) {
            // Same response as unknown accounts and accepted requests; no account-existence oracle.
            // The delivery helper retains this attempt's hash and original expiry.
            console.error("[auth/forgot-password] email confirmation unavailable");
            return NextResponse.json({ message: RESET_REQUEST_MESSAGE }, { status: 200 });
          }
          console.error("[auth/forgot-password] email delivery failed:", error);
          await logForgotPasswordEvent({
            request: guardedRequest,
            eventType: "auth.password_reset.rejected",
            userId: user.id,
            email,
            reason: "email_delivery_failed",
          });
          throw error;
        }

        await logForgotPasswordEvent({
          request: guardedRequest,
          eventType: "auth.password_reset.sent",
          userId: user.id,
          email,
        });

        return NextResponse.json(
          { message: RESET_REQUEST_MESSAGE },
          { status: 200 },
        );
      } catch (error) {
        if (error instanceof RateLimitExceededError) {
          await logForgotPasswordEvent({
            request: guardedRequest,
            eventType: "auth.password_reset.rejected",
            reason: "rate_limited",
          });
          return NextResponse.json(
            { message: error.message },
            {
              status: 429,
              headers: { "Retry-After": String(error.retryAfterSeconds) },
            },
          );
        }

        if (error instanceof z.ZodError) {
          await logForgotPasswordEvent({
            request: guardedRequest,
            eventType: "auth.password_reset.rejected",
            reason: "invalid_payload",
          });
          const message = error.issues.map((issue) => issue.message).join("；");
          return NextResponse.json({ message }, { status: 400 });
        }

        console.error("[auth/forgot-password] failed:", error);
        await logForgotPasswordEvent({
          request: guardedRequest,
          eventType: "auth.password_reset.rejected",
          reason: "internal_error",
        });
        return NextResponse.json(
          { message: "发送重置验证码失败，请稍后重试" },
          { status: 500 },
        );
      }
    },
  );
}
