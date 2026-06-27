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
import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { authVerificationTokens, users } from "@/lib/db/schema";
import { reportEvent } from "@/lib/server/observability";
import { sendZeaburEmail } from "@/lib/server/email/zeabur-email";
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

const FORGOT_PASSWORD_IP_WINDOW_MS = 60 * 60 * 1000;
const FORGOT_PASSWORD_EMAIL_COOLDOWN_MS = 60 * 1000;
const FORGOT_PASSWORD_DAILY_WINDOW_MS = 72 * 60 * 60 * 1000;

function buildResetCodeEmailHtml(code: string, expireMinutes: number) {
  return `
<div style="font-family:Arial,'PingFang SC','Microsoft YaHei',sans-serif;line-height:1.6;color:#111;">
  <h2 style="margin:0 0 12px;">重置学院竞赛平台密码</h2>
  <p>我们收到了你的密码重置请求。你的邮箱验证码为：</p>
  <p style="font-size:28px;font-weight:700;letter-spacing:4px;margin:12px 0;">${code}</p>
  <p>验证码 <strong>${expireMinutes} 分钟</strong>内有效，请前往重置密码页面完成后续操作。</p>
  <p>如果这不是你本人操作，请忽略此邮件。</p>
</div>`;
}

function buildResetCodeEmailText(code: string, expireMinutes: number) {
  return [
    "我们收到了你的密码重置请求。",
    "你的邮箱验证码为：",
    code,
    `验证码 ${expireMinutes} 分钟内有效，请前往重置密码页面完成后续操作。`,
    "如果这不是你本人操作，请忽略此邮件。",
  ].join("\n");
}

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
            { message: "如果该邮箱已注册，我们已发送重置验证码，请注意查收。" },
            { status: 200 },
          );
        }

        const { rawCode, tokenHash, expiresAt, expireMinutes } =
          createPasswordResetCode();
        const identifier = buildPasswordResetIdentifier(email);

        await db
          .delete(authVerificationTokens)
          .where(eq(authVerificationTokens.identifier, identifier));

        await db.insert(authVerificationTokens).values({
          identifier,
          token: tokenHash,
          expires: expiresAt,
        });

        try {
          await sendZeaburEmail({
            to: [email],
            subject: "学院竞赛平台重置验证码",
            html: buildResetCodeEmailHtml(rawCode, expireMinutes),
            text: buildResetCodeEmailText(rawCode, expireMinutes),
          });
        } catch (error) {
          await db
            .delete(authVerificationTokens)
            .where(eq(authVerificationTokens.identifier, identifier));
          console.error("[auth/forgot-password] email delivery failed:", error);
          await logForgotPasswordEvent({
            request: guardedRequest,
            eventType: "auth.password_reset.rejected",
            userId: user.id,
            email,
            reason: "email_delivery_failed",
          });
          return NextResponse.json(
            { message: "如果该邮箱已注册，我们已发送重置验证码，请注意查收。" },
            { status: 200 },
          );
        }

        await logForgotPasswordEvent({
          request: guardedRequest,
          eventType: "auth.password_reset.sent",
          userId: user.id,
          email,
        });

        return NextResponse.json(
          { message: "如果该邮箱已注册，我们已发送重置验证码，请注意查收。" },
          { status: 200 },
        );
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
