import { and, asc, count, desc, eq, gt, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { escapeLikePattern, normalizeSearchText, type SearchMode } from "@/lib/search";

import { buildSignupEmailCodeIdentifier } from "@/lib/auth/email-verification";
import { buildPasswordResetIdentifier } from "@/lib/auth/password-reset";
import { getDb } from "@/lib/db/client";
import { ClubForbiddenError, ClubValidationError } from "@/server/errors/club-errors";
import { isDemoDataEnabled } from "@/lib/db/config";
import { getRoleLabel, normalizeUserRole, pickPrimaryRole, type AssignableUserRole } from "@/lib/auth/role-utils";
import { users as mockUsers } from "@/lib/mock-data";
import {
  buildProtectedUserFields,
  hashEmailLookup,
  maskEmail,
  resolveDisplayStudentNo,
  resolveStoredEmail,
  resolveStoredPhone,
  resolveStoredStudentNo,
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
  registrationTeamMembers,
  roleAssignments,
  securityEvents,
  userProfiles,
  users as usersTable,
} from "@/lib/db/schema";

const WRITE_DISABLED_MESSAGE =
  "当前未配置数据库，写操作已禁用。请先配置 DATABASE_URL。";

export interface AdminRoleAssignmentRecord {
  id: string;
  role: UserRole;
  scopeType: "global" | "competition" | "club";
  clubSlug?: string | null;
  competitionId: string | null;
  competitionTitle: string | null;
  expiresAt: string | null;
}

export interface AdminUserRecord {
  id: string;
  name: string;
  email: string;
  studentNo?: string | null;
  college: string;
  status: PlatformUser["status"];
  primaryRole: UserRole;
  canReplaceRoles?: boolean;
  roleAssignments: AdminRoleAssignmentRecord[];
}

interface ListAdminUsersOptions {
  userId?: string;
  userIds?: string[];
  keyword?: string;
  mode?: SearchMode;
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
  mode?: SearchMode;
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

  const ordinary = normalizeSearchText(keyword, input.mode);
  return haystacks.some(value => input.mode === "exact" ? normalizeSearchText(value, "exact") === ordinary : normalizeSearchText(value).includes(ordinary));
}

type UserReader = Pick<ReturnType<typeof getDb>, "select">;

export async function listAdminUsers(options: ListAdminUsersOptions = {}, reader?: UserReader) {
  const normalizedKeyword = options.keyword?.trim().toLowerCase() ?? "";
  const exactEmailKeyword =
    normalizedKeyword.includes("@") && options.canSearchExactEmail
      ? normalizedKeyword
      : null;
  const exactEmailHash = exactEmailKeyword
    ? hashEmailLookup(exactEmailKeyword)
    : null;

  if (isDemoDataEnabled()) {
    const mockUserRows = mockUsers
      .filter(item => !options.userId || item.id === options.userId)
      .map((item) => ({
        row: item,
        maskedEmail: maskEmail(item.email) ?? "",
        roles: [normalizeUserRole(item.role) as UserRole],
      }))
      .filter((item) =>
        matchesAdminUserKeyword({
          keyword: options.keyword,
          mode: options.mode,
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
        studentNo: null,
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

  const db = reader ?? getDb();
  const [userRows, roleRows] = await Promise.all([
    db
      .select({
        id: usersTable.id,
        name: usersTable.name,
        email: usersTable.email,
        emailHash: usersTable.emailHash,
        emailCiphertext: usersTable.emailCiphertext,
        analyticsStudentKind: usersTable.analyticsStudentKind,
        studentNo: usersTable.studentNo,
        studentNoCiphertext: usersTable.studentNoCiphertext,
        college: usersTable.college,
        status: usersTable.status,
      })
      .from(usersTable)
      .where(options.userId ? eq(usersTable.id, options.userId) : options.userIds ? (options.userIds.length ? inArray(usersTable.id, options.userIds) : sql`false`) : undefined)
      .orderBy(desc(usersTable.createdAt)),
    db
      .select({
        id: roleAssignments.id,
        userId: roleAssignments.userId,
        role: roleAssignments.role,
        scopeType: roleAssignments.scopeType,
        competitionId: roleAssignments.competitionId,
        clubSlug: roleAssignments.clubSlug,
        expiresAt: roleAssignments.expiresAt,
      })
      .from(roleAssignments)
      .where(and(buildActiveAssignmentFilter(options.userId), options.userIds ? (options.userIds.length ? inArray(roleAssignments.userId, options.userIds) : sql`false`) : undefined)),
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
  const fixedRoles = new Set<string>();
  for (const row of roleRows) {
    // The editor only represents global roles and scoped competition_admin grants.
    if (row.role === "content_editor" || row.role === "teacher_user" ||
        (row.scopeType === "competition" && row.role !== "competition_admin")) fixedRoles.add(row.userId);
    const list = assignmentMap.get(row.userId) ?? [];
    const normalizedRole = row.scopeType === "club" ? row.role : normalizeUserRole(row.role);
    list.push({
      id: row.id,
      role: normalizedRole,
      scopeType: row.scopeType,
      clubSlug: row.clubSlug,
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
        mode: options.mode,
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
      // Only the paginated list needs an identifier. Keep it out of command snapshots.
      ...(options.userIds ? { studentNo: resolveDisplayStudentNo(item.raw) } : {}),
      college: item.raw.college ?? "-",
      status: item.raw.status,
      primaryRole: pickPrimaryRole(item.roleList.map((role) => role.role)),
      canReplaceRoles: !fixedRoles.has(item.raw.id),
      roleAssignments: item.roleList,
    }));
}

export async function getAdminUserById(userId: string, reader?: UserReader) {
  const users = await listAdminUsers({ userId }, reader);
  return users.find((item) => item.id === userId);
}

/** Filter before hydration; historical missing email projections alone use a bounded scan. */
export async function listAdminUserPage(options: ListAdminUsersOptions, page: number, pageSize: number) {
  if (isDemoDataEnabled()) {
    const all = await listAdminUsers(options);
    return { users: all.slice((page - 1) * pageSize, page * pageSize), total: all.length, page, pageSize };
  }
  return getDb().transaction(async tx => {
    const rawKeyword = options.keyword?.trim().toLowerCase() ?? "";
    const q = normalizeSearchText(rawKeyword, options.mode);
    const textMatches = (text: string) => options.mode === "exact" ? normalizeSearchText(text, "exact") === q : normalizeSearchText(text).includes(q);
    let keywordCondition: SQL | undefined;
    if (rawKeyword) {
      const fallbackIds: string[] = [];
      let cursor: string | undefined;
      // PostgreSQL lower() follows the database collation. In C databases it
      // leaves Greek/Latin capitals unchanged, unlike the existing JS matcher.
      // Read only minimal exceptional fields and keep those comparisons in JS.
      const exceptionalText = String.raw`[^\u0001-\u007f\u3400-\u9fff]`;
      const fallbackRows = or(isNull(usersTable.emailMasked),
        sql`normalize(${usersTable.emailMasked}, NFKC) ~ ${exceptionalText}`,
        !rawKeyword.includes("@") ? sql`normalize(${usersTable.name}, NFKC) ~ ${exceptionalText}` : undefined,
        !rawKeyword.includes("@") ? sql`normalize(${usersTable.college}, NFKC) ~ ${exceptionalText}` : undefined);
      for (;;) {
        const missing = await tx.select({ id: usersTable.id, name: usersTable.name, college: usersTable.college,
          emailMasked: usersTable.emailMasked, email: usersTable.email,
          emailHash: usersTable.emailHash, emailCiphertext: usersTable.emailCiphertext }).from(usersTable)
          .where(and(fallbackRows, cursor ? gt(usersTable.id, cursor) : undefined)).orderBy(asc(usersTable.id)).limit(250);
        for (const row of missing) {
          const email = row.emailMasked === null ? resolveStoredEmail(row) : "";
          const masked = row.emailMasked ?? maskEmail(email) ?? "";
          const matches = rawKeyword.includes("@")
            ? masked.toLowerCase().includes(rawKeyword) || (options.canSearchExactEmail && email.toLowerCase() === rawKeyword)
            : [row.name, row.college ?? "-", masked].some(textMatches);
          if (matches) fallbackIds.push(row.id);
        }
        if (missing.length < 250) break;
        cursor = missing[missing.length - 1].id;
      }
      const normalized = (column: SQL) => {
        const trimmed = sql`regexp_replace(normalize(${column}, NFKC), '^\\s+|\\s+$', '', 'g')`;
        return options.mode === "exact" ? sql`lower(${trimmed})` : sql`lower(regexp_replace(${trimmed}, '\\s+', ' ', 'g'))`;
      };
      const matchColumn = (column: SQL) => and(sql`normalize(${column}, NFKC) !~ ${exceptionalText}`,
        options.mode === "exact" ? sql`${normalized(column)} = ${q}` : sql`${normalized(column)} like ${`%${escapeLikePattern(q)}%`} escape '!'`);
      const maskedMatch = rawKeyword.includes("@")
        ? and(sql`normalize(${usersTable.emailMasked}, NFKC) !~ ${exceptionalText}`, sql`lower(${usersTable.emailMasked}) like ${`%${escapeLikePattern(rawKeyword)}%`} escape '!'`)
        : matchColumn(sql`${usersTable.emailMasked}`);
      const emailMatch = rawKeyword.includes("@") && options.canSearchExactEmail ? or(eq(usersTable.emailHash, hashEmailLookup(rawKeyword)), and(sql`normalize(${usersTable.email}, NFKC) !~ ${exceptionalText}`, sql`lower(${usersTable.email}) = ${rawKeyword}`)) : undefined;
      const fallbackMatch = fallbackIds.length ? sql`${usersTable.id} in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(fallbackIds)}::jsonb) as value)` : undefined;
      if (rawKeyword.includes("@")) keywordCondition = or(maskedMatch, emailMatch, fallbackMatch);
      else {
        const statuses = (Object.keys(adminUserStatusSearchMap) as PlatformUser["status"][]).filter(status => adminUserStatusSearchMap[status].some(textMatches));
        const storedRoles: UserRole[] = ["super_admin", "business_admin", "competition_admin", "analytics_viewer", "security_admin", "temporary_admin", "content_editor", "supervisor", "teacher_user", "student_user", "club_admin"];
        const matchingRoles = storedRoles.flatMap(role => (["global", "competition", "club"] as const).filter(scopeType => {
          const normalizedRole = scopeType === "club" ? role : normalizeUserRole(role);
          return [normalizedRole, getRoleLabel(normalizedRole)].some(textMatches);
        }).map(scopeType => and(eq(roleAssignments.role, role), eq(roleAssignments.scopeType, scopeType))!));
        const roleMatch = matchingRoles.length ? sql`exists(select 1 from ${roleAssignments} where ${and(eq(roleAssignments.userId, usersTable.id), buildActiveAssignmentFilter(), or(...matchingRoles))})` : undefined;
        const fallbackStudent = ["student_user", getRoleLabel("student_user")].some(textMatches) ? sql`not exists(select 1 from ${roleAssignments} where ${and(eq(roleAssignments.userId, usersTable.id), buildActiveAssignmentFilter())})` : undefined;
        keywordCondition = or(matchColumn(sql`${usersTable.name}`), matchColumn(sql`coalesce(${usersTable.college}, '-')`), maskedMatch, fallbackMatch,
          statuses.length ? inArray(usersTable.status, statuses) : undefined, roleMatch, fallbackStudent);
      }
    }
    const [total] = await tx.select({ value: count() }).from(usersTable).where(keywordCondition);
    const rows = await tx.select({ id: usersTable.id }).from(usersTable).where(keywordCondition)
      .orderBy(desc(usersTable.createdAt), desc(usersTable.id)).limit(pageSize).offset((page - 1) * pageSize);
    const users = await listAdminUsers({ userIds: rows.map(row => row.id) }, tx);
    const byId = new Map(users.map(row => [row.id, row]));
    return { users: rows.map(row => byId.get(row.id)!), total: total.value, page, pageSize };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

// Only the single-user editor may read these fields. Keep list and PATCH responses masked.
export async function getAdminUserProfile(userId: string) {
  const [row] = await getDb().select({
    name: usersTable.name, college: usersTable.college, major: usersTable.major,
    className: usersTable.className, grade: usersTable.grade,
    studentNo: usersTable.studentNo, studentNoCiphertext: usersTable.studentNoCiphertext,
    phone: usersTable.phone, phoneCiphertext: usersTable.phoneCiphertext,
    nickname: userProfiles.nickname, gender: userProfiles.gender, birthday: userProfiles.birthday,
  }).from(usersTable).leftJoin(userProfiles, eq(userProfiles.userId, usersTable.id))
    .where(eq(usersTable.id, userId)).limit(1);
  if (!row) return null;
  return {
    name: row.name, college: row.college ?? "", major: row.major ?? "",
    className: row.className ?? "", grade: row.grade ?? "",
    studentNo: resolveStoredStudentNo(row) ?? "", phone: resolveStoredPhone(row) ?? "",
    nickname: row.nickname ?? "", gender: row.gender, birthday: row.birthday?.toISOString().slice(0, 10) ?? "",
  };
}

export async function updateUserStatus(
  userId: string,
  status: PlatformUser["status"],
) {
  return updateAdminUser({ userId, status });
}

export async function replaceUserRoleAssignments(
  input: ReplaceUserRoleAssignmentsInput,
) {
  return updateAdminUser(input);
}

/** Profile, status, non-club grants, bounded command snapshot and audit commit together. */
export async function updateAdminUser(input: Omit<ReplaceUserRoleAssignmentsInput, "assignments"> & {
  assignments?: ReplaceUserRoleAssignmentsInput["assignments"];
  profile?: Partial<NonNullable<Awaited<ReturnType<typeof getAdminUserProfile>>>>;
  status?: PlatformUser["status"];
  referrer?: string | null;
}) {
  if (isDemoDataEnabled()) {
    throw new Error(WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  const normalizedAssignments = input.assignments === undefined ? undefined : (input.assignments.length > 0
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

  return db.transaction(async (tx) => {
    // Club commands take the same lock. Stable ordering avoids A/B deadlocks.
    const locked = await tx.select().from(usersTable).where(inArray(usersTable.id,
      [...new Set([input.userId, ...(input.grantedBy ? [input.grantedBy] : [])])])).orderBy(asc(usersTable.id)).for("update");
    const user = locked.find(item => item.id === input.userId);
    if (!user) throw new Error("用户不存在");
    if (input.grantedBy) {
      const actor = locked.find(item => item.id === input.grantedBy);
      const grants = await tx.select().from(roleAssignments).where(and(buildActiveAssignmentFilter(input.grantedBy),
        eq(roleAssignments.scopeType, "global"))).for("share");
      if (actor?.status !== "active" || !grants.some(grant => ["super_admin", "temporary_admin"].includes(grant.role))) {
        throw new ClubForbiddenError("用户管理授权已撤销或到期。");
      }
    }
    const before = await getAdminUserById(input.userId, tx);
    if (normalizedAssignments && (before?.primaryRole === "teacher_user" || normalizedAssignments.some(item => item.role === "teacher_user"))) {
      throw new ClubValidationError("教师权限由教师注册入口授予，不能与其他权限互换或叠加。");
    }
    if (normalizedAssignments && before?.canReplaceRoles === false) {
      throw new ClubValidationError("当前权限组包含限定赛事或旧版赋权，不能整组替换。");
    }
    for (const assignment of normalizedAssignments ?? []) {
      if (assignment.role !== "competition_admin" && assignment.competitionId) {
        throw new ClubValidationError("只有比赛管理员可通过此入口指定比赛作用域。");
      }
      if (assignment.role === "competition_admin") {
        if (!assignment.competitionId) {
          throw new Error("比赛管理员必须指定比赛作用域");
        }
        const competition = await tx.query.competitions.findFirst({
          where: eq(competitions.id, assignment.competitionId),
        });
        if (!competition) {
          throw new ClubValidationError("指定的比赛不存在", "INVALID_INPUT", 400);
        }
      }
    }

    const now = new Date();
    const { name, studentNo, phone, college, major, grade, className, nickname, gender, birthday } = input.profile ?? {};
    if (input.status || input.profile) {
      await tx.update(usersTable).set({
        status: input.status, name, college, major, grade, className, updatedAt: now,
        ...buildProtectedUserFields({ studentNo, phone }),
        ...(studentNo === "" && { studentNo: null, studentNoHash: null, studentNoCiphertext: null }),
        ...(phone === "" && { phone: null, phoneHash: null, phoneCiphertext: null }),
      }).where(eq(usersTable.id, input.userId));
    }
    if (nickname !== undefined || gender !== undefined || birthday !== undefined) {
      const fields = {
        nickname, gender, birthday: birthday === undefined ? undefined : birthday ? new Date(birthday) : null,
        updatedAt: now,
      };
      await tx.insert(userProfiles).values({ userId: user.id, ...fields })
        .onConflictDoUpdate({ target: userProfiles.userId, set: fields });
    }
    if (normalizedAssignments) {
      await tx
        .update(roleAssignments)
        .set({ revokedAt: now })
        .where(
          and(
            eq(roleAssignments.userId, input.userId),
            // 社团管理员绑定由 club_admin 接口管理，替换后台角色时不得一并撤销。
            ne(roleAssignments.scopeType, "club"),
          ),
        );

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
    }
    const snapshot = await getAdminUserById(input.userId, tx);
    if (!snapshot || snapshot.roleAssignments.length > 1000) {
      throw new ClubValidationError("用户赋权超过1000项，请先整理后重试。", "COLLECTION_LIMIT_EXCEEDED", 413);
    }
    if (input.grantedBy) await tx.insert(eventLogs).values({
      userId: input.grantedBy, eventType: "admin.user.updated", targetType: "user", targetId: input.userId,
      sourcePage: "/api/admin/users/[id]", referrer: input.referrer?.slice(0, 255) ?? null,
      metadataJson: { method: "PATCH", fromStatus: user.status, toStatus: snapshot.status,
        profileFields: Object.keys(input.profile ?? {}),
        fromRoles: before?.roleAssignments.map(item => item.role) ?? [], toRoles: snapshot.roleAssignments.map(item => item.role) },
    });
    return snapshot;
  });
}

export async function deleteUserWithRelatedData(userId: string) {
  if (isDemoDataEnabled()) {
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
    await tx.update(registrationTeamMembers).set({ memberUserId: null }).where(and(
      eq(registrationTeamMembers.memberRole, "advisor"), eq(registrationTeamMembers.memberUserId, userId),
    ));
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
