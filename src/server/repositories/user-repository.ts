import { and, desc, eq, gt, inArray, isNull, or } from "drizzle-orm";

import { buildSignupEmailCodeIdentifier } from "@/lib/auth/email-verification";
import { buildPasswordResetIdentifier } from "@/lib/auth/password-reset";
import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { getRoleLabel, normalizeUserRole, pickPrimaryRole, type AssignableUserRole } from "@/lib/auth/role-utils";
import { users as mockUsers } from "@/lib/mock-data";
import {
  hashEmailLookup,
  maskEmail,
  resolveStoredEmail,
} from "@/lib/security/personal-data";
import type { PlatformUser, UserRole } from "@/lib/types";
import {
  accessLog,
  apiErrorLogs,
  authAccounts,
  authSessions,
  authVerificationTokens,
  competitions,
  eventLogs,
  registrations,
  roleAssignments,
  securityEvents,
  users as usersTable,
} from "@/lib/db/schema";

const WRITE_DISABLED_MESSAGE =
  "当前未配置数据库，写操作已禁用。请先配置 DATABASE_URL。";

export interface AdminRoleAssignmentRecord {
  id: string;
  role: UserRole;
  scopeType: "global" | "competition";
  competitionId: string | null;
  competitionTitle: string | null;
  expiresAt: string | null;
}

export interface AdminUserRecord {
  id: string;
  name: string;
  email: string;
  college: string;
  status: PlatformUser["status"];
  primaryRole: UserRole;
  roleAssignments: AdminRoleAssignmentRecord[];
}

interface ListAdminUsersOptions {
  keyword?: string;
  canSearchExactEmail?: boolean;
}

export interface ReplaceUserRoleAssignmentsInput {
  userId: string;
  assignments: Array<{
    role: AssignableUserRole;
    competitionId?: string | null;
  }>;
  grantedBy?: string;
}

function buildActiveAssignmentFilter(userId?: string) {
  const now = new Date();
  const baseConditions = [
    isNull(roleAssignments.revokedAt),
    or(isNull(roleAssignments.expiresAt), gt(roleAssignments.expiresAt, now)),
  ];

  if (userId) {
    return and(eq(roleAssignments.userId, userId), ...baseConditions);
  }

  return and(...baseConditions);
}

const adminUserStatusSearchMap: Record<PlatformUser["status"], string[]> = {
  active: ["active", "正常"],
  pending_verification: ["pending_verification", "待验证", "待驗證"],
  disabled: ["disabled", "已禁用", "禁用"],
};

function matchesAdminUserKeyword(input: {
  keyword?: string;
  name: string;
  email: string;
  emailHashMatches?: boolean;
  maskedEmail: string;
  college: string;
  status: PlatformUser["status"];
  roles: UserRole[];
  canSearchExactEmail: boolean;
}) {
  const keyword = input.keyword?.trim().toLowerCase();
  if (!keyword) {
    return true;
  }

  if (keyword.includes("@")) {
    return (
      input.maskedEmail.toLowerCase().includes(keyword) ||
      (input.canSearchExactEmail &&
        (input.email.toLowerCase() === keyword || input.emailHashMatches === true))
    );
  }

  const roleKeywords = input.roles.flatMap((role) => [role, getRoleLabel(role)]);
  const haystacks = [
    input.name,
    input.maskedEmail,
    input.college,
    ...adminUserStatusSearchMap[input.status],
    ...roleKeywords,
  ];

  return haystacks.some((value) => value.toLowerCase().includes(keyword));
}

export async function listAdminUsers(options: ListAdminUsersOptions = {}) {
  const normalizedKeyword = options.keyword?.trim().toLowerCase() ?? "";
  const exactEmailKeyword =
    normalizedKeyword.includes("@") && options.canSearchExactEmail
      ? normalizedKeyword
      : null;
  const exactEmailHash = exactEmailKeyword
    ? hashEmailLookup(exactEmailKeyword)
    : null;

  if (!isDatabaseConfigured()) {
    const mockUserRows = mockUsers
      .map((item) => ({
        row: item,
        maskedEmail: maskEmail(item.email) ?? "",
        roles: [normalizeUserRole(item.role) as UserRole],
      }))
      .filter((item) =>
        matchesAdminUserKeyword({
          keyword: options.keyword,
          name: item.row.name,
          email: item.row.email,
          maskedEmail: item.maskedEmail,
          college: item.row.college,
          status: item.row.status,
          roles: item.roles,
          canSearchExactEmail: options.canSearchExactEmail ?? false,
        }),
      )
      .map((item) => item.row);

    return mockUserRows.map<AdminUserRecord>((item) => {
      const normalizedRole = normalizeUserRole(item.role);
      return {
        id: item.id,
        name: item.name,
        email: maskEmail(item.email),
        college: item.college,
        status: item.status,
        primaryRole: normalizedRole,
        roleAssignments: [
          {
            id: `mock-${item.id}`,
            role: normalizedRole,
            scopeType: normalizedRole === "competition_admin" ? "competition" : "global",
            competitionId: null,
            competitionTitle: null,
            expiresAt: null,
          },
        ],
      };
    });
  }

  const db = getDb();
  const [userRows, roleRows] = await Promise.all([
    db
      .select({
        id: usersTable.id,
        name: usersTable.name,
        email: usersTable.email,
        emailHash: usersTable.emailHash,
        emailCiphertext: usersTable.emailCiphertext,
        college: usersTable.college,
        status: usersTable.status,
      })
      .from(usersTable)
      .orderBy(desc(usersTable.createdAt)),
    db
      .select({
        id: roleAssignments.id,
        userId: roleAssignments.userId,
        role: roleAssignments.role,
        scopeType: roleAssignments.scopeType,
        competitionId: roleAssignments.competitionId,
        expiresAt: roleAssignments.expiresAt,
      })
      .from(roleAssignments)
      .where(buildActiveAssignmentFilter()),
  ]);

  const competitionIds = roleRows
    .map((item) => item.competitionId)
    .filter((item): item is string => Boolean(item));

  const competitionMap = new Map<string, string>();
  if (competitionIds.length > 0) {
    const competitionRows = await db
      .select({
        id: competitions.id,
        title: competitions.title,
      })
      .from(competitions)
      .where(inArray(competitions.id, competitionIds));

    for (const item of competitionRows) {
      competitionMap.set(item.id, item.title);
    }
  }

  const assignmentMap = new Map<string, AdminRoleAssignmentRecord[]>();
  for (const row of roleRows) {
    const list = assignmentMap.get(row.userId) ?? [];
    const normalizedRole = normalizeUserRole(row.role);
    list.push({
      id: row.id,
      role: normalizedRole,
      scopeType: row.scopeType,
      competitionId: row.competitionId,
      competitionTitle: row.competitionId
        ? competitionMap.get(row.competitionId) ?? null
        : null,
      expiresAt: row.expiresAt?.toISOString() ?? null,
    });
    assignmentMap.set(row.userId, list);
  }

  return userRows
    .map((row) => {
      const roleList = assignmentMap.get(row.id) ?? [
        {
          id: `fallback-${row.id}`,
          role: "student_user" as UserRole,
          scopeType: "global" as const,
          competitionId: null,
          competitionTitle: null,
          expiresAt: null,
        },
      ];
      const email = resolveStoredEmail(row);
      const emailHashMatches =
        Boolean(exactEmailHash) && row.emailHash === exactEmailHash;
      const searchableEmail = emailHashMatches && exactEmailKeyword
        ? exactEmailKeyword
        : email;
      const maskedEmail = maskEmail(searchableEmail) ?? "";

      return {
        raw: row,
        email: searchableEmail,
        emailHashMatches,
        maskedEmail,
        roleList,
      };
    })
    .filter((item) =>
      matchesAdminUserKeyword({
        keyword: options.keyword,
        name: item.raw.name,
        email: item.email,
        emailHashMatches: item.emailHashMatches,
        maskedEmail: item.maskedEmail,
        college: item.raw.college ?? "-",
        status: item.raw.status,
        roles: item.roleList.map((role) => role.role),
        canSearchExactEmail: options.canSearchExactEmail ?? false,
      }),
    )
    .map<AdminUserRecord>((item) => ({
      id: item.raw.id,
      name: item.raw.name,
      email: item.maskedEmail,
      college: item.raw.college ?? "-",
      status: item.raw.status,
      primaryRole: pickPrimaryRole(item.roleList.map((role) => role.role)),
      roleAssignments: item.roleList,
    }));
}

export async function getAdminUserById(userId: string) {
  const users = await listAdminUsers();
  return users.find((item) => item.id === userId);
}

export async function updateUserStatus(
  userId: string,
  status: PlatformUser["status"],
) {
  if (!isDatabaseConfigured()) {
    throw new Error(WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  const updated = await db
    .update(usersTable)
    .set({ status, updatedAt: new Date() })
    .where(eq(usersTable.id, userId))
    .returning({ id: usersTable.id });

  if (updated.length === 0) {
    throw new Error("用户不存在");
  }

  return getAdminUserById(userId);
}

export async function replaceUserRoleAssignments(
  input: ReplaceUserRoleAssignmentsInput,
) {
  if (!isDatabaseConfigured()) {
    throw new Error(WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  const user = await db.query.users.findFirst({
    where: eq(usersTable.id, input.userId),
  });
  if (!user) {
    throw new Error("用户不存在");
  }

  const normalizedAssignments = (input.assignments.length > 0
    ? input.assignments
    : [{ role: "student_user" as const }])
    .map((item) => ({
      role: normalizeUserRole(item.role),
      competitionId: item.competitionId?.trim() || null,
    }))
    .filter(
      (item, index, list) =>
        list.findIndex(
          (candidate) =>
            candidate.role === item.role &&
            (candidate.competitionId ?? null) === (item.competitionId ?? null),
        ) === index,
    );

  for (const assignment of normalizedAssignments) {
    if (assignment.role === "competition_admin") {
      if (!assignment.competitionId) {
        throw new Error("比赛管理员必须指定比赛作用域");
      }
      const competition = await db.query.competitions.findFirst({
        where: eq(competitions.id, assignment.competitionId),
      });
      if (!competition) {
        throw new Error("指定的比赛不存在");
      }
    }
  }

  const now = new Date();
  await db.transaction(async (tx) => {
    await tx
      .update(roleAssignments)
      .set({ revokedAt: now })
      .where(eq(roleAssignments.userId, input.userId));

    await tx.insert(roleAssignments).values(
      normalizedAssignments.map((assignment) => ({
        userId: input.userId,
        role: assignment.role,
        scopeType: assignment.role === "competition_admin" ? "competition" : "global",
        competitionId:
          assignment.role === "competition_admin" ? assignment.competitionId : null,
        grantedBy: input.grantedBy ?? null,
        expiresAt:
          assignment.role === "temporary_admin"
            ? new Date(now.getTime() + 6 * 60 * 60 * 1000)
            : null,
        revokedAt: null,
      })) as Array<{
        userId: string;
        role: AssignableUserRole;
        scopeType: "global" | "competition";
        competitionId: string | null;
        grantedBy: string | null;
        expiresAt: Date | null;
        revokedAt: null;
      }>,
    );
  });

  return getAdminUserById(input.userId);
}

export async function deleteUserWithRelatedData(userId: string) {
  if (!isDatabaseConfigured()) {
    throw new Error(WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  const user = await db.query.users.findFirst({
    where: eq(usersTable.id, userId),
  });
  if (!user) {
    throw new Error("用户不存在");
  }

  const email = resolveStoredEmail(user);
  const passwordResetIdentifier = buildPasswordResetIdentifier(email);
  const signupCodeIdentifier = buildSignupEmailCodeIdentifier(email);

  await db.transaction(async (tx) => {
    await tx.delete(registrations).where(eq(registrations.applicantUserId, userId));
    await tx.delete(eventLogs).where(eq(eventLogs.userId, userId));
    await tx.delete(apiErrorLogs).where(eq(apiErrorLogs.userId, userId));
    await tx.delete(securityEvents).where(eq(securityEvents.userId, userId));
    await tx.delete(accessLog).where(eq(accessLog.userId, userId));
    await tx
      .delete(authVerificationTokens)
      .where(
        or(
          eq(authVerificationTokens.identifier, passwordResetIdentifier),
          eq(authVerificationTokens.identifier, signupCodeIdentifier),
        ),
      );
    await tx.delete(authAccounts).where(eq(authAccounts.userId, userId));
    await tx.delete(authSessions).where(eq(authSessions.userId, userId));
    await tx.delete(usersTable).where(eq(usersTable.id, userId));
  });

  return {
    id: user.id,
    name: user.name,
    emailHash: user.emailHash ?? hashEmailLookup(email),
    emailMasked: maskEmail(email),
  };
}

export function describeRolePermissions(role: AssignableUserRole) {
  switch (role) {
    case "super_admin":
      return "全站读写，含系统配置、业务管理、安全中心和用户权限。";
    case "business_admin":
      return "可读写业务管理模块，并可查看全站后台页面。";
    case "competition_admin":
      return "可查看业务管理模块，并在授权比赛范围内读写比赛、报名、通知等内容。";
    case "analytics_viewer":
      return "只读数据看板与分析结果，不可修改业务数据。";
    case "security_admin":
      return "可访问并读写安全中心，不具备其他业务写权限。";
    case "temporary_admin":
      return "获得 6 小时超级管理员权限，到期后自动失效。";
    case "supervisor":
      return "后台只读，不可执行写操作。";
    case "student_user":
      return "学生端权限，不进入管理员工作台。";
    default:
      return `${getRoleLabel(role)}权限`;
  }
}
