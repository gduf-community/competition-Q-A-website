import type { UserRole } from "@/lib/types";

export interface SessionUser {
  id?: string;
  name: string;
  email?: string;
  role: UserRole;
  roles: UserRole[];
  scopedCompetitionIds: string[];
  scopedClubSlugs: string[];
  source: "authjs" | "env_fallback" | "anonymous";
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

export async function getSessionUser(): Promise<SessionUser> {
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
