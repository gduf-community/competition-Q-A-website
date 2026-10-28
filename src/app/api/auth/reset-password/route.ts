import { NextResponse } from "next/server";
import { and, eq, gt, or, sql } from "drizzle-orm";
import { hash } from "bcryptjs";
import { z } from "zod";

import {
  buildPasswordResetIdentifier,
  hashPasswordResetCode,
} from "@/lib/auth/password-reset";
import { clearLoginRateLimits } from "@/lib/auth/login-rate-limit";
import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { authVerificationTokens, users } from "@/lib/db/schema";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import {
  enforceRateLimit,
  RateLimitConfigurationError,
  RateLimitExceededError,
} from "@/lib/security/rate-limit";
import { hashEmailLookup } from "@/lib/security/personal-data";
import { hashSecurityIdentifier, resolveClientIp } from "@/lib/security/security-event";

const resetPasswordSchema = z
  .object({
    email: z.string().trim().toLowerCase().email("邮箱格式错误"),
    verificationCode: z.string().trim().optional(),
    token: z.string().trim().optional(),
    password: z
      .string()
      .min(8, "密码至少需要 8 位")
      .regex(/[A-Za-z]/, "密码需包含字母")
      .regex(/\d/, "密码需包含数字"),
    confirmPassword: z.string().min(8, "请再次输入密码"),
  })
  .refine(
    (data) =>
      Boolean(data.token) ||
      (typeof data.verificationCode === "string" &&
        /^\d{6}$/.test(data.verificationCode)),
    {
      message: "请输入 6 位邮箱验证码",
      path: ["verificationCode"],
    },
  )
  .refine((data) => data.password === data.confirmPassword, {
    message: "两次输入的密码不一致",
    path: ["confirmPassword"],
  });

const RESET_PASSWORD_IP_WINDOW_MS = 60 * 60 * 1000;
const RESET_PASSWORD_ACCOUNT_WINDOW_MS = 10 * 60 * 1000;

class PasswordResetRejectedError extends Error {
  constructor(readonly reason: "user_invalid" | "verification_invalid_or_expired") {
    super(reason);
  }
}

async function logResetPasswordEvent(input: {
  request: Request;
  eventType:
    | "auth.password_reset.completed"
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
      scope: "api:auth:reset-password",
      rateLimit: {
        namespace: "auth:reset-password:ip",
        limit: 20,
        windowMs: RESET_PASSWORD_IP_WINDOW_MS,
        message: "重置密码请求过于频繁，请稍后再试。",
        requireDistributedInProduction: true,
      },
    },
    async ({ request: guardedRequest }) => {
      try {
        if (!isDatabaseConfigured()) {
          return NextResponse.json(
            { message: "当前环境未配置数据库，暂不可重置密码" },
            { status: 503 },
          );
        }

        const body = resetPasswordSchema.parse(await guardedRequest.json());
        const email = body.email;
        await enforceRateLimit({
          namespace: "auth:reset-password:account",
          key: `email:${hashSecurityIdentifier(email)}`,
          limit: 10,
          windowMs: RESET_PASSWORD_ACCOUNT_WINDOW_MS,
          message: "该账号的重置尝试过于频繁，请稍后再试。",
          requireDistributedInProduction: true,
        });
        const identifier = buildPasswordResetIdentifier(email);
        const tokenHash = hashPasswordResetCode(
          body.token ?? body.verificationCode ?? "",
        );

        const db = getDb();
        const tokenRecord = await db
          .select({
            identifier: authVerificationTokens.identifier,
            token: authVerificationTokens.token,
            expires: authVerificationTokens.expires,
          })
          .from(authVerificationTokens)
          .where(
            and(
              eq(authVerificationTokens.identifier, identifier),
              eq(authVerificationTokens.token, tokenHash),
            ),
          )
          .limit(1);

        const matchedToken = tokenRecord[0];
        if (!matchedToken || matchedToken.expires <= new Date()) {
          await logResetPasswordEvent({
            request: guardedRequest,
            eventType: "auth.password_reset.rejected",
            email,
            reason: "verification_invalid_or_expired",
          });
          return NextResponse.json(
            { message: "重置凭证无效或已过期，请重新获取。" },
            { status: 400 },
          );
        }

        const user = await db.query.users.findFirst({
          where: or(
            eq(users.emailHash, hashEmailLookup(email)),
            eq(users.email, email),
          ),
        });
        if (!user || user.status !== "active") {
          await logResetPasswordEvent({
            request: guardedRequest,
            eventType: "auth.password_reset.rejected",
            email,
            reason: "user_invalid",
          });
          return NextResponse.json(
            { message: "重置凭证无效或已过期，请重新获取。" },
            { status: 400 },
          );
        }

        const nextPasswordHash = await hash(body.password, 12);

        await db.transaction(async (tx) => {
          // Serialize resets for this account and recheck its current status.
          const [currentUser] = await tx
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.id, user.id), eq(users.status, "active")))
            .for("update");
          if (!currentUser) throw new PasswordResetRejectedError("user_invalid");

          // The earlier read is only a fast rejection. Authorization happens here,
          // after hashing and lock waits, and rolls back with the password write.
          const [consumedToken] = await tx
            .delete(authVerificationTokens)
            .where(and(
              eq(authVerificationTokens.identifier, identifier),
              eq(authVerificationTokens.token, tokenHash),
              gt(authVerificationTokens.expires, sql`clock_timestamp()`),
            ))
            .returning({ identifier: authVerificationTokens.identifier });
          if (!consumedToken) {
            throw new PasswordResetRejectedError("verification_invalid_or_expired");
          }

          await tx
            .update(users)
            .set({
              passwordHash: nextPasswordHash,
              sessionVersion: sql`${users.sessionVersion} + 1`,
              updatedAt: new Date(),
            })
            .where(eq(users.id, user.id));

          await tx
            .delete(authVerificationTokens)
            .where(eq(authVerificationTokens.identifier, identifier));
        });

        await clearLoginRateLimits(guardedRequest, email);
        await logResetPasswordEvent({
          request: guardedRequest,
          eventType: "auth.password_reset.completed",
          userId: user.id,
          email,
        });

        return NextResponse.json(
          { message: "密码已重置，请使用新密码登录。" },
          { status: 200 },
        );
      } catch (error) {
        if (error instanceof PasswordResetRejectedError) {
          await logResetPasswordEvent({
            request: guardedRequest,
            eventType: "auth.password_reset.rejected",
            reason: error.reason,
          });
          return NextResponse.json(
            { message: "重置凭证无效或已过期，请重新获取。" },
            { status: 400 },
          );
        }

        if (error instanceof RateLimitExceededError) {
          await logResetPasswordEvent({
            request: guardedRequest,
            eventType: "auth.password_reset.rejected",
            reason: "account_rate_limited",
          });
          return NextResponse.json(
            { message: error.message },
            {
              status: 429,
              headers: { "Retry-After": String(error.retryAfterSeconds) },
            },
          );
        }

        if (error instanceof RateLimitConfigurationError) {
          await logResetPasswordEvent({
            request: guardedRequest,
            eventType: "auth.password_reset.rejected",
            reason: "rate_limit_unavailable",
          });
          return NextResponse.json(
            { message: "安全限流服务暂不可用，请稍后重试。" },
            { status: 503 },
          );
        }

        if (error instanceof z.ZodError) {
          await logResetPasswordEvent({
            request: guardedRequest,
            eventType: "auth.password_reset.rejected",
            reason: "invalid_payload",
          });
          const message = error.issues.map((issue) => issue.message).join("；");
          return NextResponse.json({ message }, { status: 400 });
        }

        console.error("[auth/reset-password] failed:", error);
        await logResetPasswordEvent({
          request: guardedRequest,
          eventType: "auth.password_reset.rejected",
          reason: "internal_error",
        });
        return NextResponse.json(
          { message: "重置密码失败，请稍后重试。" },
          { status: 500 },
        );
      }
    },
  );
}
