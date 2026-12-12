import { NextResponse } from "next/server";
import { eq, or } from "drizzle-orm";
import { hash } from "bcryptjs";
import { z } from "zod";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { roleAssignments, users } from "@/lib/db/schema";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import {
  buildProtectedUserFields,
  hashEmailLookup,
  resolveStoredEmail,
} from "@/lib/security/personal-data";
import {
  enforceRateLimit,
  RateLimitExceededError,
} from "@/lib/security/rate-limit";
import { hashSecurityIdentifier, resolveClientIp } from "@/lib/security/security-event";

const teacherRegisterSchema = z.object({
  email: z.string().trim().toLowerCase().email("请输入有效邮箱"),
  password: z
    .string()
    .min(8, "密码至少需要 8 位")
    .regex(/[A-Za-z]/, "密码需包含字母")
    .regex(/\d/, "密码需包含数字"),
});

const REGISTER_WINDOW_MS = 60 * 60 * 1000;

async function logTeacherRegisterEvent(input: {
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
      registerType: "teacher",
    },
  });
}

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:auth:register:teacher",
      rateLimit: {
        namespace: "auth:register:teacher:ip",
        limit: 3,
        windowMs: REGISTER_WINDOW_MS,
        message: "教师注册请求过于频繁，请稍后再试。",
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
        const body = teacherRegisterSchema.parse(await guardedRequest.json());

        await enforceRateLimit({
          namespace: "auth:register:teacher:email",
          key: hashEmailLookup(body.email),
          limit: 3,
          windowMs: REGISTER_WINDOW_MS,
          message: "当前邮箱注册请求过于频繁，请稍后再试。",
        });

        const emailExists = await db.query.users.findFirst({
          where: or(
            eq(users.emailHash, hashEmailLookup(body.email)),
            eq(users.email, body.email),
          ),
        });
        if (emailExists) {
          await logTeacherRegisterEvent({
            request: guardedRequest,
            eventType: "auth.register.rejected",
            email: body.email,
            reason: "email_exists",
          });
          return NextResponse.json({ message: "该邮箱已注册" }, { status: 409 });
        }

        const teacherName = body.email.split("@")[0] ?? "教师用户";
        const passwordHash = await hash(body.password, 12);
        const protectedUser = buildProtectedUserFields({
          email: body.email,
          studentNo: "123456789",
        });
        const created = await db
          .insert(users)
          .values({
            name: teacherName,
            analyticsStudentKind: "teacher",
            email: protectedUser.email!,
            emailHash: protectedUser.emailHash!,
            emailCiphertext: protectedUser.emailCiphertext!,
            studentNo: protectedUser.studentNo!,
            studentNoHash: protectedUser.studentNoHash!,
            studentNoCiphertext: protectedUser.studentNoCiphertext!,
            college: "001",
            className: "001",
            grade: "2024",
            passwordHash,
            status: "active",
          })
          .returning({
            id: users.id,
            name: users.name,
            email: users.email,
            emailCiphertext: users.emailCiphertext,
          });

        const createdUser = created[0];
        if (!createdUser) {
          throw new Error("创建账号失败");
        }

        await db.insert(roleAssignments).values({
          userId: createdUser.id,
          role: "student_user",
          scopeType: "global",
        });

        const resolvedEmail = resolveStoredEmail(createdUser);
        await logTeacherRegisterEvent({
          request: guardedRequest,
          eventType: "auth.register.success",
          userId: createdUser.id,
          email: resolvedEmail,
        });

        return NextResponse.json(
          {
            user: {
              id: createdUser.id,
              name: createdUser.name,
              email: resolvedEmail,
            },
          },
          { status: 201 },
        );
      } catch (error) {
        if (error instanceof RateLimitExceededError) {
          await logTeacherRegisterEvent({
            request: guardedRequest,
            eventType: "auth.register.rejected",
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
          await logTeacherRegisterEvent({
            request: guardedRequest,
            eventType: "auth.register.rejected",
            reason: "invalid_payload",
          });
          const message = error.issues.map((issue) => issue.message).join("，");
          return NextResponse.json({ message }, { status: 400 });
        }

        console.error("[register/teacher] failed:", error);
        await logTeacherRegisterEvent({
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
