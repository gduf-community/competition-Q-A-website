import { NextResponse } from "next/server";
import { eq, or } from "drizzle-orm";
import { z } from "zod";

import {
  buildSignupEmailCodeIdentifier,
  createSignupEmailCode,
  resolveSignupEmailCodeDailyLimit,
} from "@/lib/auth/email-verification";
import { resolveDayKeyInTimezone } from "@/lib/auth/password-reset";
import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { authVerificationTokens, users } from "@/lib/db/schema";
import { sendZeaburEmail } from "@/lib/server/email/zeabur-email";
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

function buildSignupCodeEmailHtml(code: string, expireMinutes: number) {
  return `
<div style="font-family:Arial,'PingFang SC','Microsoft YaHei',sans-serif;line-height:1.6;color:#111;">
  <h2 style="margin:0 0 12px;">学院竞赛平台注册验证码</h2>
  <p>你的注册验证码为：</p>
  <p style="font-size:28px;font-weight:700;letter-spacing:4px;margin:12px 0;">${code}</p>
  <p>验证码 <strong>${expireMinutes} 分钟</strong>内有效。如非本人操作，请忽略此邮件。</p>
</div>`;
}

function buildSignupCodeEmailText(code: string, expireMinutes: number) {
  return [
    "你的学院竞赛平台注册验证码：",
    code,
    `验证码 ${expireMinutes} 分钟内有效。`,
    "如非本人操作，请忽略此邮件。",
  ].join("\n");
}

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
  return withApiGuard(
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
    async ({ request: guardedRequest }) => {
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

        await db
          .delete(authVerificationTokens)
          .where(eq(authVerificationTokens.identifier, identifier));

        await db.insert(authVerificationTokens).values({
          identifier,
          token: tokenHash,
          expires: expiresAt,
        });

        await sendZeaburEmail({
          to: [email],
          subject: "学院竞赛平台注册验证码",
          html: buildSignupCodeEmailHtml(rawCode, expireMinutes),
          text: buildSignupCodeEmailText(rawCode, expireMinutes),
        });

        await logSignupCodeEvent({
          request: guardedRequest,
          eventType: "auth.register.code_sent",
          email,
        });

        return NextResponse.json(
          { message: `验证码已发送到 ${email}，${expireMinutes} 分钟内有效。` },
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
          const message = error.issues.map((issue) => issue.message).join("；");
          return NextResponse.json({ message }, { status: 400 });
        }

        console.error("[register/send-code] failed:", error);
        return NextResponse.json(
          { message: "发送验证码失败，请稍后重试" },
          { status: 500 },
        );
      }
    },
  );
}
