import type { UserRole } from "@/lib/types";
import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured, isDemoDataEnabled } from "@/lib/db/config";
import { roleAssignments, users } from "@/lib/db/schema";
import { pickPrimaryRole } from "@/lib/auth/role-utils";
import { resolveStoredEmail } from "@/lib/security/personal-data";
import { clubsData } from "@/lib/data/clubs";
export interface RegistrationDataGrant {
  id: string;
  role: string;
  scopeType: string;
  competitionId: string | null;
  clubSlug: string | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

export interface SessionUser {
  id?: string;
  name: string;
  email?: string;
  role: UserRole;
  roles: UserRole[];
  scopedCompetitionIds: string[];
  scopedClubSlugs: string[];
  source: "authjs" | "env_fallback" | "anonymous";
  // Server-only raw assignments; never copied to the JWT or public session DTO.
  registrationGrants?: RegistrationDataGrant[];
  // Server-only claims for revalidating long-lived requests.
  sessionVersion?: number;
  sessionExpiresAt?: number;
}

const validRoles: UserRole[] = [
  "super_admin",
  "business_admin",
  "competition_admin",
  "analytics_viewer",
  "security_admin",
  "temporary_admin",
  "content_editor",
  "supervisor",
  "student_user",
];

/** Rebuild authorization from persisted active assignments, never from client/JWT role claims. */
export async function resolveCurrentSessionUser(userId: string, sessionVersion?: unknown, reader?: Pick<ReturnType<typeof getDb>, "select">): Promise<SessionUser | undefined> {
  if (sessionVersion !== undefined && !Number.isSafeInteger(sessionVersion)) return undefined;
  const current = (await resolveCurrentSessionUsers([userId], reader)).get(userId);
  return current && (sessionVersion === undefined || sessionVersion === current.sessionVersion) ? current : undefined;
}

/** One fresh database snapshot per batch; callers still check each connection's signed version. */
export async function resolveCurrentSessionUsers(userIds: readonly string[], reader?: Pick<ReturnType<typeof getDb>, "select">): Promise<Map<string, SessionUser>> {
  const result = new Map<string, SessionUser>();
  if (!userIds.length || isDemoDataEnabled() || !isDatabaseConfigured()) return result;
  const db = reader ?? getDb();
  const rows = await db.select({ user: users, assignment: roleAssignments }).from(users).leftJoin(roleAssignments, and(
    eq(roleAssignments.userId, users.id),
    isNull(roleAssignments.revokedAt),
    or(isNull(roleAssignments.expiresAt), gt(roleAssignments.expiresAt, new Date())),
  )).where(and(inArray(users.id, [...new Set(userIds)]), eq(users.status, "active")));
  const grouped = new Map<string, { user: typeof users.$inferSelect; records: Array<typeof roleAssignments.$inferSelect> }>();
  for (const row of rows) {
    let group = grouped.get(row.user.id);
    if (!group) { group = { user: row.user, records: [] }; grouped.set(row.user.id, group); }
    if (row.assignment) group.records.push(row.assignment);
  }
  for (const { user, records: joinedRecords } of grouped.values()) {
    // A pool/lock wait can cross an expiry after the SQL parameters were constructed.
    const records = joinedRecords.filter(item => !item.revokedAt && (!item.expiresAt || item.expiresAt.getTime() > Date.now()));
    const validAssignments = records.filter((item) =>
      (item.scopeType === "global" && item.role !== "club_admin" && item.role !== "competition_admin") ||
      (item.scopeType === "competition" && item.role === "competition_admin" && item.competitionId) ||
      (item.scopeType === "club" && item.role === "club_admin" && clubsData.some(club => club.id === item.clubSlug)),
    );
    const roles: UserRole[] = [...new Set(validAssignments.map((item) => item.role))];
    result.set(user.id, {
      id: user.id, name: user.name, email: resolveStoredEmail(user),
      role: pickPrimaryRole(roles), roles: roles.length ? roles : ["student_user"],
      scopedCompetitionIds: [...new Set(validAssignments.filter((item) => item.scopeType === "competition").map((item) => item.competitionId!))],
      scopedClubSlugs: [...new Set(validAssignments.filter((item) => item.scopeType === "club").map((item) => item.clubSlug!))],
      source: "authjs",
      sessionVersion: user.sessionVersion,
      registrationGrants: records,
    });
  }
  return result;
}

function parseBooleanEnv(raw: string | undefined, defaultValue: boolean) {
  if (raw === undefined) {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

function resolveFallbackRole() {
  const role = (process.env.MVP_SESSION_ROLE ?? "").trim() as UserRole;
  if (validRoles.includes(role)) {
    return role;
  }
  return "student_user";
}

function shouldAllowEnvFallback() {
  if (process.env.NODE_ENV === "production") {
    return false;
  }
  return parseBooleanEnv(
    process.env.MVP_ALLOW_ENV_SESSION_FALLBACK,
    false,
  );
}

function getAnonymousSessionUser(): SessionUser {
  return {
    name: "未登录用户",
    role: "student_user",
    roles: ["student_user"],
    scopedCompetitionIds: [],
    scopedClubSlugs: [],
    source: "anonymous",
  };
}

export async function getSessionUser(options: { requireCurrentAuthorization?: boolean } = {}): Promise<SessionUser> {
  if (options.requireCurrentAuthorization) {
    // Auth.js callbacks mask authorization-store errors as anonymous sessions.
    // For sensitive reads, verify the same Auth.js cookie and read current grants directly.
    const [{ getToken }, { headers }] = await Promise.all([import("next-auth/jwt"), import("next/headers")]);
    const secret = process.env.AUTH_SECRET?.trim();
    if (!secret) throw new Error("Authentication configuration unavailable.");
    const cookieName = process.env.NODE_ENV === "production" ? "__Secure-authjs.session-token" : "authjs.session-token";
    const token = await getToken({ req: { headers: await headers() }, secret, cookieName, salt: cookieName });
    const userId = token?.uid ?? token?.sub;
    if (typeof userId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) return getAnonymousSessionUser();
    if (!isDatabaseConfigured() || isDemoDataEnabled()) throw new Error("Authorization store unavailable.");
    const current = await resolveCurrentSessionUser(userId, token?.sessionVersion ?? 0);
    return current ? { ...current, sessionExpiresAt: typeof token?.exp === "number" ? token.exp * 1000 : 0 } : getAnonymousSessionUser();
  }
  if (isDemoDataEnabled()) return getAnonymousSessionUser();
  try {
    const { auth } = await import("@/lib/auth/auth");
    const session = await auth();
    if (session?.user) {
      return {
        id: session.user.id,
        name: session.user.name ?? "未命名用户",
        email: session.user.email ?? undefined,
        role: session.user.role,
        roles: session.user.roles ?? [session.user.role],
        scopedCompetitionIds: session.user.scopedCompetitionIds ?? [],
        scopedClubSlugs: session.user.scopedClubSlugs ?? [],
        source: "authjs",
      };
    }
  } catch {
    // 数据库或 Auth.js 尚未初始化时，回退到环境变量会话。
  }

  const fallbackName = process.env.MVP_SESSION_USER?.trim();
  const fallbackRole = process.env.MVP_SESSION_ROLE?.trim();
  const hasExplicitFallback = Boolean(fallbackName) && Boolean(fallbackRole);

  if (!hasExplicitFallback || !shouldAllowEnvFallback()) {
    return getAnonymousSessionUser();
  }

  const fallbackId =
    process.env.MVP_SESSION_USER_ID?.trim() ||
    "00000000-0000-0000-0000-000000000001";
  const fallbackScopes = process.env.MVP_SESSION_SCOPED_COMPETITIONS?.trim();
  const fallbackClubScopes = process.env.MVP_SESSION_SCOPED_CLUBS?.trim();
  const fallbackResolvedRole = resolveFallbackRole();

  return {
    id: fallbackId,
    name: fallbackName || "平台访客",
    role: fallbackResolvedRole,
    roles: [fallbackResolvedRole],
    scopedCompetitionIds: fallbackScopes
      ? fallbackScopes.split(",").map((s) => s.trim())
      : [],
    scopedClubSlugs: fallbackClubScopes
      ? fallbackClubScopes.split(",").map((s) => s.trim())
      : [],
    source: "env_fallback",
  };
}
