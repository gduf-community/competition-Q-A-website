import { and, eq, gt, isNull, or } from "drizzle-orm";
import NextAuth, { type DefaultSession } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { compare } from "bcryptjs";
import { z } from "zod";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { roleAssignments, users } from "@/lib/db/schema";
import { pickPrimaryRole } from "@/lib/auth/role-utils";
import { clearLoginRateLimits } from "@/lib/auth/login-rate-limit";
import { reportEvent } from "@/lib/server/observability";
import { hashEmailLookup, resolveStoredEmail } from "@/lib/security/personal-data";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import {
  hashSecurityIdentifier,
  resolveClientIp,
  safeEmitSecurityEvent,
} from "@/lib/security/security-event";
import type { UserRole } from "@/lib/types";

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email("邮箱格式错误"),
  password: z.string().min(8, "密码至少 8 位"),
});

type AuthUserRole = UserRole;

const hasDb = isDatabaseConfigured();
const db = hasDb ? getDb() : null;
const isProduction = process.env.NODE_ENV === "production";
const authSecret = process.env.AUTH_SECRET?.trim();
const SESSION_COOKIE_NAME = isProduction
  ? "__Secure-authjs.session-token"
  : "authjs.session-token";

function parseSessionMaxAgeSeconds() {
  const raw = Number(process.env.AUTH_SESSION_MAX_AGE_SECONDS ?? "43200");
  if (!Number.isFinite(raw) || raw <= 0) {
    return 43200;
  }
  return Math.floor(raw);
}

function safePathFromRequest(request: Request) {
  try {
    return new URL(request.url).pathname;
  } catch {
    return "/api/auth/callback/credentials";
  }
}

function normalizeEmailFromCredentials(rawCredentials: unknown) {
  if (!rawCredentials || typeof rawCredentials !== "object") {
    return "";
  }

  const record = rawCredentials as Record<string, unknown>;
  if (typeof record.email !== "string") {
    return "";
  }
  return record.email.trim().toLowerCase();
}

async function logLoginEvent(input: {
  request: Request;
  eventType: "auth.login.failed" | "auth.login.success";
  userId?: string | null;
  email?: string;
  reason?: string;
}) {
  const path = safePathFromRequest(input.request);
  const ip = resolveClientIp(input.request);
  const userAgent = input.request.headers.get("user-agent");
  const emailHash = input.email
    ? hashSecurityIdentifier(input.email)
    : undefined;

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
      ip,
      userAgent,
      reason: input.reason,
      emailHash,
    },
  });

  await safeEmitSecurityEvent({
    source: "auth",
    eventType: input.eventType,
    severity: input.eventType === "auth.login.success" ? "info" : "medium",
    userId: input.userId ?? null,
    ip,
    method: input.request.method,
    path,
    status: input.eventType === "auth.login.success" ? 200 : 401,
    userAgent,
    requestId: input.request.headers.get("x-request-id"),
    origin: input.request.headers.get("origin"),
    referer: input.request.headers.get("referer"),
    metadata: {
      reason: input.reason ?? null,
      email_hash: emailHash ?? null,
    },
  });
}

async function enforceLoginRateLimit(request: Request, email: string) {
  const ip = resolveClientIp(request) ?? "unknown";
  const normalizedEmail = email || "unknown";

  await enforceRateLimit({
    namespace: "auth:login:ip-email",
    key: `${ip}:${normalizedEmail}`,
    limit: 5,
    windowMs: 10 * 60 * 1000,
    message: "登录失败次数过多，请稍后再试。",
  });

  await enforceRateLimit({
    namespace: "auth:login:ip",
    key: ip,
    limit: 30,
    windowMs: 10 * 60 * 1000,
    message: "当前 IP 登录请求过于频繁，请稍后再试。",
  });

  await enforceRateLimit({
    namespace: "auth:login:email",
    key: normalizedEmail,
    limit: 10,
    windowMs: 10 * 60 * 1000,
    message: "当前账号登录请求过于频繁，请稍后再试。",
  });
}

if (isProduction && (!authSecret || authSecret.length < 32)) {
  throw new Error("AUTH_SECRET 未配置或长度不足 32，生产环境拒绝启动。");
}

async function resolveUserRole(userId: string) {
  if (!db) {
    return {
      role: "student_user" as AuthUserRole,
      roles: ["student_user"] as AuthUserRole[],
      scopedCompetitionIds: [],
      scopedClubSlugs: [],
    };
  }

  const now = new Date();
  const records = await db
    .select({
      role: roleAssignments.role,
      competitionId: roleAssignments.competitionId,
      clubSlug: roleAssignments.clubSlug,
    })
    .from(roleAssignments)
    .where(
      and(
        eq(roleAssignments.userId, userId),
        isNull(roleAssignments.revokedAt),
        or(isNull(roleAssignments.expiresAt), gt(roleAssignments.expiresAt, now)),
      ),
    );

  const roles = records.map((item) => item.role as AuthUserRole);
  const role = pickPrimaryRole(roles) as AuthUserRole;
  const scopedCompetitionIds = records
    .map((item) => item.competitionId)
    .filter((item): item is string => Boolean(item));
  const scopedClubSlugs = records
    .filter((item) => item.role === "club_admin")
    .map((item) => item.clubSlug)
    .filter((item): item is string => Boolean(item));

  return {
    role,
    roles: roles.length > 0 ? roles : (["student_user"] as AuthUserRole[]),
    scopedCompetitionIds,
    scopedClubSlugs,
  };
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  secret: authSecret,
  trustHost: true,
  useSecureCookies: isProduction,
  session: {
    strategy: "jwt",
    maxAge: parseSessionMaxAgeSeconds(),
    updateAge: 60 * 60,
  },
  jwt: {
    maxAge: parseSessionMaxAgeSeconds(),
  },
  cookies: {
    sessionToken: {
      name: SESSION_COOKIE_NAME,
      options: {
        httpOnly: true,
        secure: isProduction,
        sameSite: "lax",
        path: "/",
      },
    },
  },
  pages: {
    signIn: "/sign-in",
  },
  logger: {
    error(error) {
      console.error("[auth:error]", error);
    },
    warn(code) {
      console.warn("[auth:warn]", code);
    },
  },
  providers: [
    Credentials({
      name: "Credentials",
      credentials: {
        email: { label: "邮箱", type: "email" },
        password: { label: "密码", type: "password" },
      },
      async authorize(rawCredentials, request) {
        if (!db) {
          return null;
        }

        const inputEmail = normalizeEmailFromCredentials(rawCredentials);

        try {
          await enforceLoginRateLimit(request, inputEmail);
        } catch {
          await logLoginEvent({
            request,
            eventType: "auth.login.failed",
            email: inputEmail,
            reason: "rate_limited",
          });
          return null;
        }

        const parsed = loginSchema.safeParse(rawCredentials);
        if (!parsed.success) {
          await logLoginEvent({
            request,
            eventType: "auth.login.failed",
            email: inputEmail,
            reason: "invalid_payload",
          });
          return null;
        }

        const { email, password } = parsed.data;
        const user = await db.query.users.findFirst({
          where: or(
            eq(users.emailHash, hashEmailLookup(email)),
            eq(users.email, email),
          ),
        });
        if (!user || !user.passwordHash) {
          await logLoginEvent({
            request,
            eventType: "auth.login.failed",
            email,
            reason: "user_not_found",
          });
          return null;
        }

        if (user.status !== "active") {
          await logLoginEvent({
            request,
            eventType: "auth.login.failed",
            userId: user.id,
            email,
            reason: "user_inactive",
          });
          return null;
        }

        const ok = await compare(password, user.passwordHash);
        if (!ok) {
          await logLoginEvent({
            request,
            eventType: "auth.login.failed",
            userId: user.id,
            email,
            reason: "password_mismatch",
          });
          return null;
        }

        await clearLoginRateLimits(request, email);
        await logLoginEvent({
          request,
          eventType: "auth.login.success",
          userId: user.id,
          email,
        });

        const { role, roles, scopedCompetitionIds, scopedClubSlugs } =
          await resolveUserRole(user.id);
        return {
          id: user.id,
          name: user.name,
          email: resolveStoredEmail(user),
          role,
          roles,
          scopedCompetitionIds,
          scopedClubSlugs,
        };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      const mutableToken = token as typeof token & {
        uid?: string;
        role?: AuthUserRole;
        roles?: AuthUserRole[];
        scopedCompetitionIds?: string[];
        scopedClubSlugs?: string[];
      };
      if (user) {
        mutableToken.uid = user.id;
        mutableToken.role = (user as { role?: AuthUserRole }).role ?? "student_user";
        mutableToken.roles =
          (user as { roles?: AuthUserRole[] }).roles ??
          [mutableToken.role];
        mutableToken.scopedCompetitionIds =
          (user as { scopedCompetitionIds?: string[] }).scopedCompetitionIds ?? [];
        mutableToken.scopedClubSlugs =
          (user as { scopedClubSlugs?: string[] }).scopedClubSlugs ?? [];
      }
      return mutableToken;
    },
    async session({ session, token }) {
      const typedToken = token as typeof token & {
        uid?: string;
        role?: AuthUserRole;
        roles?: AuthUserRole[];
        scopedCompetitionIds?: string[];
        scopedClubSlugs?: string[];
      };

      const role = typedToken.role ?? "student_user";
      const roles = typedToken.roles ?? [role];
      const scopedCompetitionIds = typedToken.scopedCompetitionIds ?? [];
      const scopedClubSlugs = typedToken.scopedClubSlugs ?? [];
      const userId = typedToken.uid ?? typedToken.sub;

      if (session.user) {
        session.user.id = userId ?? "";
        session.user.role = role;
        session.user.roles = roles;
        session.user.scopedCompetitionIds = scopedCompetitionIds;
        session.user.scopedClubSlugs = scopedClubSlugs;
      }
      return session;
    },
  },
});

declare module "next-auth" {
  interface Session {
    user: DefaultSession["user"] & {
      id: string;
      role: AuthUserRole;
      roles: AuthUserRole[];
      scopedCompetitionIds: string[];
      scopedClubSlugs: string[];
    };
  }

  interface User {
    role?: AuthUserRole;
    roles?: AuthUserRole[];
    scopedCompetitionIds?: string[];
    scopedClubSlugs?: string[];
  }
}
