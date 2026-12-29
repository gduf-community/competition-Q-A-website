import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";

import type { SessionUser } from "@/lib/auth/session";
import { pickPrimaryRole } from "@/lib/auth/role-utils";
import { clubsData } from "@/lib/data/clubs";
import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured, isDemoDataEnabled } from "@/lib/db/config";
import { roleAssignments, users } from "@/lib/db/schema";
import { resolveDisplayStudentNo, resolveStoredEmail } from "@/lib/security/personal-data";
import type { UserRole } from "@/lib/types";

/** Rebuild authorization from persisted active assignments, never from client/JWT role claims. */
export async function resolveCurrentSessionUser(userId: string, sessionVersion?: unknown, reader?: Pick<ReturnType<typeof getDb>, "select">, includeStudentNo = false): Promise<SessionUser | undefined> {
  if (sessionVersion !== undefined && !Number.isSafeInteger(sessionVersion)) return undefined;
  const current = (await resolveCurrentSessionUsers([userId], reader, includeStudentNo)).get(userId);
  return current && (sessionVersion === undefined || sessionVersion === current.sessionVersion) ? current : undefined;
}

/** One fresh database snapshot per batch; callers still check each connection's signed version. */
export async function resolveCurrentSessionUsers(userIds: readonly string[], reader?: Pick<ReturnType<typeof getDb>, "select">, includeStudentNo = false): Promise<Map<string, SessionUser>> {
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
    // A teacher registration must never inherit a second grant, even from inconsistent legacy data.
    const teacher = records.find(item => item.scopeType === "global" && item.role === "teacher_user");
    const validAssignments = teacher ? [teacher] : records.filter((item) =>
      (item.scopeType === "global" && item.role !== "club_admin" && item.role !== "competition_admin") ||
      (item.scopeType === "competition" && item.role === "competition_admin" && item.competitionId) ||
      (item.scopeType === "club" && item.role === "club_admin" && clubsData.some(club => club.id === item.clubSlug)),
    );
    const roles: UserRole[] = [...new Set(validAssignments.map((item) => item.role))];
    result.set(user.id, {
      id: user.id, name: user.name, email: resolveStoredEmail(user),
      ...(includeStudentNo ? { studentNo: resolveDisplayStudentNo(user) } : {}),
      role: pickPrimaryRole(roles), roles: roles.length ? roles : ["student_user"],
      scopedCompetitionIds: [...new Set(validAssignments.filter((item) => item.scopeType === "competition").map((item) => item.competitionId!))],
      scopedClubSlugs: [...new Set(validAssignments.filter((item) => item.scopeType === "club").map((item) => item.clubSlug!))],
      source: "authjs",
      sessionVersion: user.sessionVersion,
      registrationGrants: teacher ? [teacher] : records,
    });
  }
  return result;
}

// Auth.js 的 exp 在读取会话时已转为毫秒。内部任务没有签名期限，不能把 0 当成缺省值。
export function isSessionExpired({ sessionExpiresAt }: Pick<SessionUser, "sessionExpiresAt">) {
  return sessionExpiresAt !== undefined && (!Number.isFinite(sessionExpiresAt) || sessionExpiresAt <= Date.now());
}

/**
 * 处理 JWT 会话与数据库用户脱节场景：
 * 数据库重置后，浏览器旧 token 里的 userId 可能已不存在。
 */
export async function resolveValidOperatorUserId(
  sessionUser: SessionUser,
): Promise<string | null> {
  const userId = sessionUser.id?.trim();
  if (!userId) {
    return null;
  }

  if (!isDatabaseConfigured()) {
    return userId;
  }

  try {
    const db = getDb();
    const row = await db.query.users.findFirst({
      columns: { id: true },
      where: eq(users.id, userId),
    });
    return row?.id ?? null;
  } catch {
    return null;
  }
}

