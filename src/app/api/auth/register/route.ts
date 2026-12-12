import { NextResponse } from "next/server";
import { and, eq, or } from "drizzle-orm";
import { hash } from "bcryptjs";
import { z } from "zod";

import {
  buildSignupEmailCodeIdentifier,
  hashSignupEmailCode,
} from "@/lib/auth/email-verification";
import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { authVerificationTokens, roleAssignments, users } from "@/lib/db/schema";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import {
  buildProtectedUserFields,
  hashEmailLookup,
  hashStudentNoLookup,
  resolveStoredEmail,
} from "@/lib/security/personal-data";
import { hashSecurityIdentifier, resolveClientIp } from "@/lib/security/security-event";

const registerSchema = z.object({
  name: z.string().trim().min(2, "请输入姓名"),
  studentId: z.string().length(9, "学号须为恰好9位字母或数字").regex(/^[A-Za-z0-9]{9}$/, "学号须为恰好9位字母或数字"),
  college: z.string().trim().min(2, "请输入学院"),
  className: z.string().trim().min(2, "请输入班级"),
  grade: z.string().trim().min(1, "请输入年级"),
  email: z.string().trim().toLowerCase().email("请输入有效邮箱"),
  password: z
    .string()
    .min(8, "密码至少需要 8 位")
    .regex(/[A-Za-z]/, "密码需包含字母")
    .regex(/\d/, "密码需包含数字"),
  verificationCode: z.string().trim().regex(/^\d{6}$/, "请输入 6 位邮箱验证码"),
});

const REGISTER_WINDOW_MS = 60 * 60 * 1000;

async function logRegisterEvent(input: {
  request: Request;
  eventType: "auth.register.success" | "auth.register.rejected";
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
      scope: "api:auth:register",
      rateLimit: {
        namespace: "auth:register:ip",
        limit: 5,
        windowMs: REGISTER_WINDOW_MS,
        message: "注册请求过于频繁，请稍后再试。",
      },
    },
    async ({ request: guardedRequest }) => {
      try {
        if (!isDatabaseConfigured()) {
          return NextResponse.json(
            { message: "当前环境未配置数据库，暂不可注册账号" },
            { status: 503 },
          );
        }

        const db = getDb();
        const body = registerSchema.parse(await guardedRequest.json());

        const emailExists = await db.query.users.findFirst({
          where: or(
            eq(users.emailHash, hashEmailLookup(body.email)),
            eq(users.email, body.email),
          ),
        });
        if (emailExists) {
          await logRegisterEvent({
            request: guardedRequest,
            eventType: "auth.register.rejected",
            email: body.email,
            reason: "email_exists",
          });
          return NextResponse.json({ message: "该邮箱或学号已注册" }, { status: 409 });
        }

        const studentExists = await db.query.users.findFirst({
          where: or(
            eq(users.studentNoHash, hashStudentNoLookup(body.studentId)),
            eq(users.studentNo, body.studentId),
          ),
        });
        if (studentExists) {
          await logRegisterEvent({
            request: guardedRequest,
            eventType: "auth.register.rejected",
            email: body.email,
            reason: "student_exists",
          });
          return NextResponse.json({ message: "该邮箱或学号已注册" }, { status: 409 });
        }

        const verificationIdentifier = buildSignupEmailCodeIdentifier(body.email);
        const verificationCodeHash = hashSignupEmailCode(body.verificationCode);
        const verificationRecord = await db
          .select({
            identifier: authVerificationTokens.identifier,
            token: authVerificationTokens.token,
            expires: authVerificationTokens.expires,
          })
          .from(authVerificationTokens)
          .where(
            and(
              eq(authVerificationTokens.identifier, verificationIdentifier),
              eq(authVerificationTokens.token, verificationCodeHash),
            ),
          )
          .limit(1);

        const matchedVerification = verificationRecord[0];
        if (!matchedVerification || matchedVerification.expires <= new Date()) {
          await logRegisterEvent({
            request: guardedRequest,
            eventType: "auth.register.rejected",
            email: body.email,
            reason: "verification_invalid_or_expired",
          });
          return NextResponse.json(
            { message: "邮箱验证码无效或已过期，请重新获取" },
            { status: 400 },
          );
        }

        const passwordHash = await hash(body.password, 12);
        const protectedUser = buildProtectedUserFields({
          email: body.email,
          studentNo: body.studentId,
        });

        const created = await db.transaction(async (tx) => {
          const inserted = await tx
            .insert(users)
            .values({
              name: body.name,
              email: protectedUser.email!,
              emailHash: protectedUser.emailHash!,
              emailCiphertext: protectedUser.emailCiphertext!,
              emailVerified: new Date(),
              analyticsStudentKind: "student",
              studentNo: protectedUser.studentNo!,
              studentNoHash: protectedUser.studentNoHash!,
              studentNoCiphertext: protectedUser.studentNoCiphertext!,
              college: body.college,
              className: body.className,
              grade: body.grade,
              passwordHash,
              status: "active",
            })
            .returning({
              id: users.id,
              name: users.name,
              email: users.email,
              emailCiphertext: users.emailCiphertext,
            });

          const createdUser = inserted[0];
          if (!createdUser) {
            throw new Error("创建账号失败");
          }

          await tx.insert(roleAssignments).values({
            userId: createdUser.id,
            role: "student_user",
            scopeType: "global",
          });

          await tx
            .delete(authVerificationTokens)
            .where(eq(authVerificationTokens.identifier, verificationIdentifier));

          return inserted;
        });

        const createdUser = created[0];
        if (!createdUser) {
          throw new Error("创建账号失败");
        }

        await logRegisterEvent({
          request: guardedRequest,
          eventType: "auth.register.success",
          userId: createdUser.id,
          email: resolveStoredEmail(createdUser),
        });

        return NextResponse.json(
          {
            user: {
              id: createdUser.id,
              name: createdUser.name,
              email: resolveStoredEmail(createdUser),
            },
          },
          { status: 201 },
        );
      } catch (error) {
        if (error instanceof z.ZodError) {
          await logRegisterEvent({
            request: guardedRequest,
            eventType: "auth.register.rejected",
            reason: "invalid_payload",
          });
          const message = error.issues.map((issue) => issue.message).join("；");
          return NextResponse.json({ message }, { status: 400 });
        }

        console.error("[register] failed:", error);
        await logRegisterEvent({
          request: guardedRequest,
          eventType: "auth.register.rejected",
          reason: "internal_error",
        });
        return NextResponse.json(
          { message: "注册失败，请稍后重试" },
          { status: 500 },
        );
      }
    },
  );
}
