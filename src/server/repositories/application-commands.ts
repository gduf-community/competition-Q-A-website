import { expireTeamPendingApplications, userApplicationFields } from "./team-repository";
import { randomUUID } from "node:crypto";
import { confirmedRosterSchema, VerifiedTeamRegistrationError } from "@/lib/contracts/applications";
import { assertTeamEnrollmentEnabled, assertTeamWindow, teamScopeKey, TEAM_POLICY_VERSION } from "@/lib/team-policy";
import { ensureCompetitionFormVersion, type RegistrationTransaction as DbTx } from "./application-form-repository";
import { and, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { ApplicationSubmission } from "@/lib/contracts/applications";
import { assertCanReviewApplications } from "@/server/permissions/competition-permissions";
import type { ApplicationStatus, UserRole } from "@/lib/types";
import { getDb } from "@/lib/db/client";
import { isSessionExpired, resolveCurrentSessionUser } from "@/lib/auth/operator-session";
import { assertCanReadRegistrationPII } from "@/server/permissions/registration-data-permissions";
import { isDemoDataEnabled } from "@/lib/db/config";
import { competitions, registrationAuditLogs, registrations, registrationTeamMembers, registrationRevisions, roleAssignments, users, competitionTeams, teamMemberships, teamActionLogs, registrationCommandReceipts } from "@/lib/db/schema";
import { ACTIVE_REGISTRATION_STATUSES, normalizeSelectedSubTrackKey, assertRegistrationTransition, assertCompetitionRegistrationWindow, assertApplicationInputForCompetition, toNextStatus, type ReviewAction } from "@/lib/registration-policy";
import { buildProtectedSnapshotFields, buildProtectedTeamMemberFields, hashEmailLookup,
  resolveStoredEmail, resolveStoredPhone, resolveStoredStudentNo, resolveSnapshotEmail, resolveSnapshotPhone, resolveSnapshotStudentNo } from "@/lib/security/personal-data";

type RegistrationStatus = ApplicationStatus;

const MOCK_WRITE_DISABLED_MESSAGE = "数据库未配置，写操作已禁用。";

export type SubmitApplicationInput = ApplicationSubmission & {
  applicantUserId?: string;
  teamId?: string;
  expectedTeamVersion?: number;
  sessionVersion?: number;
  sessionExpiresAt?: number;
  commandKey?: string;
  requestHash?: string;
  verifiedTeamStatus?: "recruiting" | "closed";
  verifiedMembers?: Array<{ userId: string; membershipId: string; accountKind: string }>;
};
function verifiedError(code: string, message: string, status = 409): never {
  throw new VerifiedTeamRegistrationError(status, code, message);
}
function assertVerifiedSessionTime(input: SubmitApplicationInput) {
  if (isSessionExpired(input))
    verifiedError("UNAUTHENTICATED", "登录会话已失效，请重新登录后重试。", 401);
}
async function lockVerifiedApplicant(tx: DbTx, input: SubmitApplicationInput) {
  const actorId = input.applicantUserId;
  if (!actorId) verifiedError("UNAUTHENTICATED", "登录会话已失效，请重新登录后重试。", 401);
  // Serialize membership commands without blocking foreign-key KEY SHARE checks.
  const [actor] = await tx.select().from(users).where(eq(users.id, actorId)).for("no key update");
  if (!actor || actor.status !== "active" || (input.sessionVersion !== undefined && actor.sessionVersion !== input.sessionVersion)) verifiedError("UNAUTHENTICATED", "登录会话已失效，请重新登录后重试。", 401);
  assertVerifiedSessionTime(input);
  return actor;
}
async function findVerifiedReceipt(tx: DbTx, input: SubmitApplicationInput, operation: string) {
  if (!input.commandKey || !input.requestHash) verifiedError("IDEMPOTENCY_KEY_REQUIRED", "请使用有效的报名请求编号。", 422);
  const [receipt] = await tx.select().from(registrationCommandReceipts).where(and(
    eq(registrationCommandReceipts.actorId, input.applicantUserId!),
    eq(registrationCommandReceipts.operation, operation),
    eq(registrationCommandReceipts.commandKey, input.commandKey)));
  if (receipt && receipt.requestHash !== input.requestHash) verifiedError("IDEMPOTENCY_CONFLICT", "请求编号已用于其他报名内容。");
  return receipt?.registrationNo;
}
async function recordVerifiedReceipt(tx: DbTx, input: SubmitApplicationInput, operation: string, registrationNo: string) {
  await tx.insert(registrationCommandReceipts).values({ actorId: input.applicantUserId!, operation,
    commandKey: input.commandKey!, requestHash: input.requestHash!, registrationNo });
}
async function prepareVerifiedSubmission(tx: DbTx, input: SubmitApplicationInput) {
  const [team] = await tx.select().from(competitionTeams).where(eq(competitionTeams.id, input.teamId!)).for("update");
  if (!team || team.competitionId !== input.competitionId) verifiedError("TEAM_NOT_FOUND", "队伍不存在。", 404);
  if (team.captainUserId !== input.applicantUserId) verifiedError("CAPTAIN_REQUIRED", "仅当前队长可提交队伍报名。", 403);
  if (team.version !== input.expectedTeamVersion) verifiedError("TEAM_VERSION_CONFLICT", "队伍成员已变化，请重新确认。");
  if (team.status !== "recruiting" && team.status !== "closed") verifiedError("TEAM_FROZEN", "队伍已冻结或解散，不能重复提交。");
  if (team.scopeKey !== teamScopeKey(input.competitionId, input.selectedSubTrack)) verifiedError("TEAM_SCOPE_CONFLICT", "报名赛道与队伍不一致。", 422);
  const members = await tx.select({ membership: teamMemberships, user: users }).from(teamMemberships)
    .innerJoin(users, eq(teamMemberships.userId, users.id)).where(and(eq(teamMemberships.teamId, team.id), eq(teamMemberships.status, "active")))
    .orderBy(teamMemberships.joinedAt, teamMemberships.id);
  const captain = members.find(row => row.membership.role === "captain" && row.user.id === input.applicantUserId);
  if (!captain || members.some(row => row.user.status !== "active") || members.length > team.capacity)
    verifiedError("MEMBERS_INVALID", "请核对队长、成员账号状态和队伍容量后再报名。", 422);
  const ordered = [captain, ...members.filter(row => row !== captain)];
  const leader = userApplicationFields(captain.user);
  const result = { ...input, ...leader, verifiedTeamStatus: team.status, applicantName: leader.name, teamName: team.name,
    teamMembers: ordered.slice(1).map(row => userApplicationFields(row.user)),
    verifiedMembers: ordered.map(row => ({ userId: row.user.id, membershipId: row.membership.id, accountKind: row.user.analyticsStudentKind })) };
  if (!confirmedRosterSchema.safeParse(result).success)
    verifiedError("PROFILE_INCOMPLETE", "队伍成员需先完善姓名、学号、学院、专业、年级和联系方式。", 422);
  return result;
}
async function preserveVerifiedSubmission(tx: DbTx, input: SubmitApplicationInput, current: typeof registrations.$inferSelect) {
  if (input.teamId !== current.teamId || input.expectedTeamVersion !== current.teamVersion)
    verifiedError("TEAM_VERSION_CONFLICT", "队伍成员已变化，请重新确认。");
  const [team] = await tx.select().from(competitionTeams).where(eq(competitionTeams.id, current.teamId!)).for("update");
  if (!team || team.status !== "frozen" || team.captainUserId !== input.applicantUserId || team.version !== current.teamVersion! + 1)
    verifiedError("TEAM_FROZEN", "队伍状态已变化，请联系管理员处理。");
  const rows = await tx.select().from(registrationTeamMembers).where(and(eq(registrationTeamMembers.registrationId, current.id),
    inArray(registrationTeamMembers.memberRole, ["leader", "member"]))).orderBy(registrationTeamMembers.sortOrder);
  const leader = rows.find(row => row.isLeader);
  if (!leader || rows.some(row => !row.memberUserId || !row.membershipId)) verifiedError("SNAPSHOT_INVALID", "成员确认快照不完整，请联系管理员。", 503);
  const snapshot = current.applicantSnapshotJson;
  const payload = current.payloadJson;
  if (teamScopeKey(current.competitionId, input.selectedSubTrack) !== teamScopeKey(current.competitionId, payload.selectedSubTrack as string | null))
    verifiedError("TEAM_SCOPE_CONFLICT", "已确认队伍报名不能更换赛道。", 422);
  return { ...input, applicantName: String(snapshot.name ?? leader.name), studentId: resolveSnapshotStudentNo(snapshot) ?? "",
    email: resolveSnapshotEmail(snapshot) ?? "", phone: resolveSnapshotPhone(snapshot) ?? "",
    college: String(snapshot.college ?? ""), major: String(snapshot.major ?? ""), grade: String(snapshot.grade ?? ""),
    teamName: String(payload.teamName ?? team.name),
    teamMembers: rows.filter(row => !row.isLeader).map(row => ({ name: row.name, studentId: resolveStoredStudentNo(row) ?? "",
      college: row.college ?? "", major: row.major ?? "", grade: row.grade ?? "", phone: resolveStoredPhone(row) ?? "", email: resolveStoredEmail(row) })),
    verifiedMembers: rows.map(row => ({
      userId: row.memberUserId!, membershipId: row.membershipId!,
      accountKind: String((row.isLeader ? snapshot.accountKind : row.memberPayloadJson.accountKind) ?? "unknown"),
    })) };
}


// Lock competition before registration, matching competition archive/save commands.
// SHARE lets unrelated applications proceed while excluding configuration/status updates.
async function lockCompetitionForRegistration(tx: DbTx, competitionId: string) {
  const [competition] = await tx.select().from(competitions)
    .where(eq(competitions.id, competitionId)).limit(1).for("share");
  if (!competition) throw new Error("比赛不存在。");
  return competition;
}
async function lockRegistrationForCommand(tx: DbTx, id: string, competitionId?: string) {
  if (!competitionId) {
    const [identity] = await tx.select({ competitionId: registrations.competitionId }).from(registrations)
      .where(eq(registrations.registrationNo, id)).limit(1);
    if (!identity) throw new Error("报名记录不存在。");
    competitionId = identity.competitionId;
  }
  const competition = await lockCompetitionForRegistration(tx, competitionId);
  const [current] = await tx.select().from(registrations)
    .where(eq(registrations.registrationNo, id)).limit(1).for("update");
  if (!current) throw new Error("报名记录不存在。");
  if (current.competitionId !== competition.id) throw new Error("报名不属于当前筛选比赛。");
  return { competition, current };
}

function buildApplicationSnapshots(input: SubmitApplicationInput, applicantId: string, now: Date, accountKind: string) {
  const payload = {
    ...(input.teamId ? { membershipSource: "verified_team", sourceTeamId: input.teamId, sourceTeamVersion: input.expectedTeamVersion } : {}),
    applicantName: input.applicantName,
    college: input.college,
    major: input.major,
    grade: input.grade,
    selectedSubTrack: input.selectedSubTrack ?? null,
    statement: input.statement ?? null,
    teamName: input.teamName ?? null,
    sensitive: {
      applicant: buildProtectedSnapshotFields({
        email: input.email,
        studentNo: input.studentId,
        phone: input.phone,
      }),
      teamMembers: (input.teamMembers ?? []).map((member) => ({
        name: member.name,
        ...buildProtectedSnapshotFields({
          email: member.email,
          studentNo: member.studentId,
          phone: member.phone,
        }),
      })),
      advisors: (input.advisors ?? []).map((advisor) => ({
        name: advisor.name,
        ...buildProtectedSnapshotFields({
          email: advisor.email,
          phone: advisor.phone,
        }),
      })),
    },
    advisors: (input.advisors ?? []).map((advisor) => ({
      name: advisor.name,
      college: advisor.college,
      major: advisor.major,
    })),
    teamMembers: (input.teamMembers ?? []).map((member) => ({
      name: member.name,
      college: member.college,
      major: member.major,
      grade: member.grade,
    })),
  } as Record<string, unknown>;

  const applicantSnapshot = {
    userId: applicantId,
    accountKind: input.verifiedMembers?.[0]?.accountKind ?? accountKind,
    name: input.applicantName,
    college: input.college,
    major: input.major,
    grade: input.grade,
    capturedAt: now.toISOString(),
    ...buildProtectedSnapshotFields({
      email: input.email,
      studentNo: input.studentId,
      phone: input.phone,
    }),
  };

  const leaderSnapshot = {
    teamName: input.teamName ?? null,
    isLeader: true,
    identity: { source: "server-applicant", userId: applicantId },
    name: input.applicantName,
    college: input.college,
    major: input.major,
    grade: input.grade,
    ...buildProtectedSnapshotFields({
      email: input.email,
      studentNo: input.studentId,
      phone: input.phone,
    }),
  };

  const teamSnapshot =
    input.mode === "team"
      ? [
          leaderSnapshot,
          ...(input.teamMembers ?? []).map((member) => ({
            teamName: input.teamName ?? null,
            isLeader: false,
            name: member.name,
            college: member.college,
            major: member.major,
            grade: member.grade,
            ...buildProtectedSnapshotFields({
              email: member.email,
              studentNo: member.studentId,
              phone: member.phone,
            }),
          })),
        ]
      : [];

  if (input.teamId) for (const [index, member] of teamSnapshot.entries()) {
    Object.assign(member, { sourceTeamId: input.teamId, sourceTeamVersion: input.expectedTeamVersion,
      memberIdentityRef: input.verifiedMembers?.[index] });
  }
  return { payload, applicantSnapshot, teamSnapshot };
}

async function insertApplicationMembers(tx: DbTx, registrationId: string, input: SubmitApplicationInput, source: "registration_submit" | "registration_update") {
  if (input.mode === "team") {
    await tx.insert(registrationTeamMembers).values([
      {
        registrationId: registrationId,
        memberUserId: input.verifiedMembers?.[0]?.userId ?? null,
        membershipId: input.verifiedMembers?.[0]?.membershipId ?? null,
        sortOrder: 0,
        isLeader: true,
        memberRole: "leader",
        name: input.applicantName,
        college: input.college,
        major: input.major,
        grade: input.grade,
        memberPayloadJson: {
          source: source,
          ...buildProtectedSnapshotFields({
            email: input.email,
            studentNo: input.studentId,
            phone: input.phone,
          }),
        },
        ...buildProtectedTeamMemberFields({
          email: input.email,
          studentNo: input.studentId,
          phone: input.phone,
        }),
      },
      ...(input.teamMembers ?? []).map((member, index) => ({
        registrationId: registrationId,
        memberUserId: input.verifiedMembers?.[index + 1]?.userId ?? null,
        membershipId: input.verifiedMembers?.[index + 1]?.membershipId ?? null,
        sortOrder: index + 1,
        isLeader: false,
        memberRole: "member",
        name: member.name,
        college: member.college,
        major: member.major,
        grade: member.grade,
        memberPayloadJson: {
          source: source,
          ...(input.teamId ? { accountKind: input.verifiedMembers?.[index + 1]?.accountKind } : {}),
          ...buildProtectedSnapshotFields({
            email: member.email,
            studentNo: member.studentId,
            phone: member.phone,
          }),
        },
        ...buildProtectedTeamMemberFields({
          email: member.email,
          studentNo: member.studentId,
          phone: member.phone,
        }),
      })),
    ]);
  }

  if (input.advisors && input.advisors.length > 0) {
    // Resolve the account on the server. Keep manually entered snapshots for external advisors.
    const emails = input.advisors.map(advisor => advisor.email.trim().toLowerCase());
    const teachers = await tx.select({ id: users.id, emailHash: users.emailHash, email: users.email })
      .from(users).innerJoin(roleAssignments, eq(roleAssignments.userId, users.id))
      .where(and(
        eq(users.status, "active"), eq(roleAssignments.role, "teacher_user"),
        eq(roleAssignments.scopeType, "global"), isNull(roleAssignments.revokedAt),
        or(isNull(roleAssignments.expiresAt), gt(roleAssignments.expiresAt, new Date())),
        or(inArray(users.emailHash, emails.map(hashEmailLookup)), and(isNull(users.emailHash), inArray(users.email, emails))),
      )).for("share");
    const teacherByEmail = new Map(teachers.map(row => [row.emailHash ?? hashEmailLookup(row.email), row.id]));
    const baseSortOrder = input.mode === "team" ? (input.teamMembers?.length ?? 0) + 1 : 0;
    await tx.insert(registrationTeamMembers).values(
      input.advisors.map((advisor, index) => ({
        registrationId: registrationId,
        memberUserId: teacherByEmail.get(hashEmailLookup(advisor.email)) ?? null,
        sortOrder: baseSortOrder + index,
        isLeader: false,
        memberRole: "advisor",
        name: advisor.name,
        college: advisor.college,
        major: advisor.major,
        memberPayloadJson: {
          source: source,
          ...buildProtectedSnapshotFields({
            email: advisor.email,
            phone: advisor.phone,
          }),
        },
        ...buildProtectedTeamMemberFields({
          email: advisor.email,
          phone: advisor.phone,
        }),
      })),
    );
  }

}

async function assertNoActiveRegistration(tx: DbTx, input: SubmitApplicationInput, applicantId: string, excludeId?: string) {
  const track = normalizeSelectedSubTrackKey(input.selectedSubTrack);
  const duplicate = await tx.query.registrations.findFirst({
    columns: { id: true },
    where: and(
      eq(registrations.competitionId, input.competitionId),
      eq(registrations.applicantUserId, applicantId),
      excludeId ? ne(registrations.id, excludeId) : undefined,
      inArray(registrations.status, [...ACTIVE_REGISTRATION_STATUSES]),
      sql`coalesce(${registrations.payloadJson} ->> 'selectedSubTrack', '') = ${track}`,
    ),
  });
  if (!duplicate) return;
  const message = track
    ? "该比赛的该子赛道已存在一条活跃报名记录。"
    : "该比赛未选择子赛道的报名已存在一条活跃记录。";
  if (input.teamId) verifiedError("ACTIVE_REGISTRATION_CONFLICT", message);
  throw new Error(message);
}

const submissionColumns = {
  id: registrations.id, applicantUserId: registrations.applicantUserId,
  revisionNo: registrations.revisionNo, formVersionId: registrations.formVersionId,
};

async function recordSubmission(
  tx: DbTx, registration: Pick<typeof registrations.$inferSelect, keyof typeof submissionColumns>, input: SubmitApplicationInput,
  snapshots: ReturnType<typeof buildApplicationSnapshots>, now: Date, previousStatus?: RegistrationStatus,
) {
  const { id: registrationId, applicantUserId, revisionNo, formVersionId } = registration;
  const action = previousStatus ? "resubmit" : "submit";
  if (previousStatus) {
    await tx.delete(registrationTeamMembers).where(eq(registrationTeamMembers.registrationId, registrationId));
  }
  await insertApplicationMembers(tx, registrationId, input, previousStatus ? "registration_update" : "registration_submit");
  await tx.insert(registrationRevisions).values({
    createdAt: now, registrationId, revisionNo, actionType: action, formVersionId, createdBy: applicantUserId,
    payloadSnapshotJson: snapshots.payload, teamSnapshotJson: snapshots.teamSnapshot,
    applicantSnapshotJson: snapshots.applicantSnapshot,
  });
  await tx.insert(registrationAuditLogs).values({
    createdAt: now, registrationId, revisionNo, action, fromStatus: previousStatus ?? "submitted", toStatus: "submitted",
    operatorUserId: applicantUserId, operatorRole: "student_user",
    comment: previousStatus ? "学生修改报名信息后重新提交。" : "学生提交报名。",
  });
}

function buildApplicationId(sequence: number) {
  const year = new Date().getFullYear();
  return `APP-${year}-${String(sequence).padStart(4, "0")}`;
}

async function nextRegistrationNo(tx: DbTx) {
  const result = await tx.execute(sql`
    SELECT nextval('application_registration_no_seq') AS sequence
  `);

  const sequence = Number(
    (result as { rows?: Array<{ sequence?: unknown }> }).rows?.[0]?.sequence ?? 0,
  );
  if (!Number.isFinite(sequence) || sequence <= 0) {
    throw new Error("生成报名编号失败。");
  }

  return buildApplicationId(sequence);
}

async function ensureApplicantUser(tx: DbTx, input: SubmitApplicationInput, locked?: typeof users.$inferSelect) {
  if (!input.applicantUserId) {
    throw new Error("登录会话已失效，请重新登录后重试。");
  }

  const applicant = locked ?? await tx.query.users.findFirst({
    where: eq(users.id, input.applicantUserId),
  });
  if (!applicant) {
    throw new Error("登录会话已失效，请重新登录后重试。");
  }

  const storedEmail = resolveStoredEmail(applicant).trim().toLowerCase();
  if (storedEmail && storedEmail !== input.email.trim().toLowerCase()) {
    throw new Error("报名邮箱必须与当前登录账号一致。");
  }

  const storedStudentNo = resolveStoredStudentNo(applicant)?.trim();
  if (storedStudentNo && storedStudentNo !== input.studentId.trim()) {
    throw new Error("报名学号必须与当前登录账号一致。");
  }

  return applicant;
}

function applyCanonicalApplicantProfile(
  input: SubmitApplicationInput,
  applicant: Awaited<ReturnType<typeof ensureApplicantUser>>,
): SubmitApplicationInput {
  return {
    ...input,
    applicantName: applicant.name?.trim() || input.applicantName,
    college: applicant.college?.trim() || input.college,
    major: applicant.major?.trim() || input.major,
    grade: applicant.grade?.trim() || input.grade,
    email: resolveStoredEmail(applicant)?.trim() || input.email,
    studentId: resolveStoredStudentNo(applicant)?.trim() || input.studentId,
    phone: resolveStoredPhone(applicant)?.trim() || input.phone,
  };
}

export async function submitApplication(input: SubmitApplicationInput) {
  if (isDemoDataEnabled()) {
    throw new Error(MOCK_WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  const insertedNo = await db.transaction(async (tx) => {
    const competition = await lockCompetitionForRegistration(tx, input.competitionId);
    let verifiedApplicant;
    if (input.teamId) {
      assertTeamEnrollmentEnabled(input.competitionId);
      verifiedApplicant = await lockVerifiedApplicant(tx, input);
      const receipt = await findVerifiedReceipt(tx, input, "submit");
      if (receipt) return receipt;
      assertTeamWindow(competition);
      input = await prepareVerifiedSubmission(tx, input);
      assertVerifiedSessionTime(input);
      assertTeamWindow(competition);
    }
    assertCompetitionRegistrationWindow(competition, "submit");
    const competitionMaxTeamSize = assertApplicationInputForCompetition(competition, input);

    const applicant = await ensureApplicantUser(tx, input, verifiedApplicant);
    if (!input.teamId) input = applyCanonicalApplicantProfile(input, applicant);

    await assertNoActiveRegistration(tx, input, applicant.id);

    const formVersionId = await ensureCompetitionFormVersion(
      tx,
      input.competitionId,
      input.mode,
      competitionMaxTeamSize,
      applicant.id,
    );
    const registrationNo = await nextRegistrationNo(tx);
    const now = new Date();

    const snapshots = buildApplicationSnapshots(input, applicant.id, now, applicant.analyticsStudentKind);
    const [registration] = await tx.insert(registrations).values({
      registrationNo, competitionId: input.competitionId, formVersionId, applicantUserId: applicant.id,
      applyMode: input.mode, teamId: input.teamId ?? null, teamVersion: input.expectedTeamVersion ?? null,
      membershipSource: input.teamId ? "verified_team" : "legacy_manual",
      status: "submitted", revisionNo: 1, submittedAt: now, latestReviewComment: "已提交，待审核。",
      payloadJson: snapshots.payload, applicantSnapshotJson: snapshots.applicantSnapshot,
    }).returning(submissionColumns);
    if (!registration) throw new Error("创建报名记录失败。");
    await recordSubmission(tx, registration, input, snapshots, now);

    if (input.teamId) {
      await tx.update(competitionTeams).set({ status: "frozen", registrationDraftCiphertext: null, version: sql`${competitionTeams.version} + 1`, updatedAt: now })
        .where(eq(competitionTeams.id, input.teamId));
      await tx.insert(teamActionLogs).values({ actorId: applicant.id, teamId: input.teamId,
        action: "registration.freeze", fromStatus: input.verifiedTeamStatus, toStatus: "frozen", reason: null,
        requestId: randomUUID(), policyVersion: TEAM_POLICY_VERSION });
      await expireTeamPendingApplications(tx, { actor: { id: applicant.id }, requestId: randomUUID() }, input.teamId,
        "队伍已提交正式报名，停止招募。", now);
      await recordVerifiedReceipt(tx, input, "submit", registrationNo);
    }
    return registrationNo;
  });

  return insertedNo;
}

export async function updateApplication(
  id: string,
  input: SubmitApplicationInput,
) {
  if (isDemoDataEnabled()) {
    throw new Error(MOCK_WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  await db.transaction(async (tx) => {
    const { current, competition } = await lockRegistrationForCommand(tx, id);
    if (!input.applicantUserId || current.applicantUserId !== input.applicantUserId) {
      throw new Error("无权修改该报名记录。");
    }
    let verifiedApplicant;
    if (current.teamId) {
      assertTeamEnrollmentEnabled(current.competitionId);
      verifiedApplicant = await lockVerifiedApplicant(tx, input);
      const receipt = await findVerifiedReceipt(tx, input, "resubmit:" + id);
      if (receipt) return;
      input = await preserveVerifiedSubmission(tx, input, current);
    } else if (input.teamId) verifiedError("SOURCE_CONFLICT", "历史报名不能改为已确认队伍报名。", 422);
    if (input.competitionId !== current.competitionId) {
      throw new Error("不得修改报名所属比赛。");
    }
    if (input.mode !== current.applyMode) {
      throw new Error("不得修改原报名模式。");
    }

    const EDITABLE_STATUSES: RegistrationStatus[] = ["rejected", "withdrawn"];
    if (!EDITABLE_STATUSES.includes(current.status)) {
      throw new Error("当前状态不允许修改报名信息。");
    }
    assertRegistrationTransition(current.status, "submitted");

    if (input.teamId) { assertVerifiedSessionTime(input); assertTeamWindow(competition); }
    assertCompetitionRegistrationWindow(competition, "resubmit");
    assertApplicationInputForCompetition(competition, input);

    const applicant = verifiedApplicant ?? await ensureApplicantUser(tx, input);
    if (!input.teamId) input = applyCanonicalApplicantProfile(input, applicant);
    await assertNoActiveRegistration(tx, input, applicant.id, current.id);

    const now = new Date();
    const snapshots = buildApplicationSnapshots(input, applicant.id, now, applicant.analyticsStudentKind);
    const [updated] = await tx.update(registrations).set({
      payloadJson: snapshots.payload, applicantSnapshotJson: snapshots.applicantSnapshot,
      status: "submitted", revisionNo: current.revisionNo + 1, submittedAt: now, updatedAt: now,
      latestReviewComment: "已更新报名信息，待审核。",
    }).where(eq(registrations.id, current.id)).returning(submissionColumns);
    if (!updated) throw new Error("报名记录不存在。");
    await recordSubmission(tx, updated, input, snapshots, now, current.status);
    if (input.teamId) await recordVerifiedReceipt(tx, input, "resubmit:" + id, id);
  });

  return id;
}

export async function withdrawApplicationByApplicant(input: {
  id: string;
  applicantUserId: string;
  comment?: string;
}) {
  if (isDemoDataEnabled()) {
    throw new Error(MOCK_WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  await db.transaction(async (tx) => {
    const { current, competition } = await lockRegistrationForCommand(tx, input.id);

    if (current.applicantUserId !== input.applicantUserId) {
      throw new Error("无权撤回该报名记录。");
    }

    assertCompetitionRegistrationWindow(competition, "withdraw");

    const allowedStatuses: RegistrationStatus[] = [
      "submitted",
      "approved",
      "rejected",
    ];
    if (!allowedStatuses.includes(current.status)) {
      throw new Error("当前状态不允许撤回报名。");
    }

    assertRegistrationTransition(current.status, "withdrawn");
    const now = new Date();
    const comment = input.comment?.trim() || "学生主动撤回报名。";

    await tx
      .update(registrations)
      .set({
        status: "withdrawn",
        latestReviewComment: comment,
        updatedAt: now,
      })
      .where(eq(registrations.id, current.id));

    await tx.insert(registrationAuditLogs).values({
      createdAt: now,
      revisionNo: current.revisionNo,
      registrationId: current.id,
      fromStatus: current.status,
      toStatus: "withdrawn",
      action: "withdraw",
      operatorUserId: input.applicantUserId,
      operatorRole: "student_user",
      comment,
    });
  });

  return input.id;
}

export async function cancelApplicationByApplicant(input: {
  id: string;
  applicantUserId: string;
  comment?: string;
}) {
  if (isDemoDataEnabled()) {
    throw new Error(MOCK_WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  await db.transaction(async (tx) => {
    const { current, competition } = await lockRegistrationForCommand(tx, input.id);

    if (current.applicantUserId !== input.applicantUserId) {
      throw new Error("无权删除该报名记录。");
    }

    if (competition.status === "archived") throw new Error("比赛已归档，不允许删除报名。");
    const allowedStatuses: RegistrationStatus[] = ["draft", "withdrawn"];
    if (!allowedStatuses.includes(current.status)) {
      throw new Error("当前状态不允许删除报名。");
    }

    const now = new Date();
    const comment = input.comment?.trim() || "学生主动删除报名。";

    await tx
      .update(registrations)
      .set({
        status: "cancelled",
        latestReviewComment: comment,
        updatedAt: now,
      })
      .where(eq(registrations.id, current.id));

    await tx.insert(registrationAuditLogs).values({
      createdAt: now,
      revisionNo: current.revisionNo,
      registrationId: current.id,
      fromStatus: current.status,
      toStatus: "cancelled",
      action: "cancel",
      operatorUserId: input.applicantUserId,
      operatorRole: "student_user",
      comment,
    });
  });

  return input.id;
}

export interface ReviewApplicationCommandInput {
  id: string;
  competitionId?: string;
  action: Extract<ReviewAction, "approve" | "reject" | "withdraw" | "cancel">;
  operator: { userId?: string; role: UserRole; roles?: UserRole[]; scopedCompetitionIds?: string[]; name: string; sessionVersion?: number; sessionExpiresAt?: number };
  comment: string;
}

export class BulkReviewUncertainCommitError extends Error {
  constructor(readonly confirmedUpdated: number) {
    super("部分批次的提交状态无法确认，请刷新列表核对后再操作。");
  }
}

async function reviewApplicationInTransaction(tx: DbTx, input: ReviewApplicationCommandInput, preflightCompetitionId?: string) {
  const { id, operator, comment } = input;
  const { current, competition } = await lockRegistrationForCommand(tx, id, preflightCompetitionId);
  if (input.competitionId && current.competitionId !== input.competitionId) throw new Error("报名不属于当前筛选比赛。");

  let reviewer = operator;
  // HTTP callers carry signed session claims; legacy trusted service callers
  // retain their existing actor contract. Refresh on this connection after locks.
  if (operator.sessionVersion !== undefined) {
    if (!operator.userId || operator.sessionExpiresAt === undefined || isSessionExpired(operator)) throw new Error("登录会话已失效，请重新登录后重试。");
    const actor = await resolveCurrentSessionUser(operator.userId, operator.sessionVersion, tx);
    if (!actor) throw new Error("登录会话已失效，请重新登录后重试。");
    assertCanReadRegistrationPII(actor, current.competitionId);
    reviewer = { ...operator, ...actor };
  }
  assertCanReviewApplications(reviewer, current.competitionId);
  if (competition.status === "archived") throw new Error("比赛已归档，不允许审核报名。");
  const toStatus = toNextStatus(current.status, input.action);

  const now = new Date();
  await tx
    .update(registrations)
    .set({
      status: toStatus,
      lastReviewedAt: now,
      lastReviewedBy: operator.userId ?? null,
      latestReviewComment: comment,
      approvedAt: toStatus === "approved" ? now : current.approvedAt,
      updatedAt: now,
    })
    .where(eq(registrations.id, current.id));

  await tx.insert(registrationAuditLogs).values({
    createdAt: now,
    registrationId: current.id,
    revisionNo: current.revisionNo,
    fromStatus: current.status,
    toStatus,
    action: input.action,
    operatorUserId: operator.userId ?? null,
    operatorRole: reviewer.role,
    comment,
  });
}

export async function reviewApplication(input: ReviewApplicationCommandInput) {
  if (isDemoDataEnabled()) throw new Error(MOCK_WRITE_DISABLED_MESSAGE);
  await getDb().transaction(tx => reviewApplicationInTransaction(tx, input));
  return input.id;
}

export async function bulkReviewApplications(input: Pick<ReviewApplicationCommandInput, "operator" | "action" | "comment"> & {
  preflight: Array<{ registrationNo: string; competitionId: string }>;
}) {
  if (isDemoDataEnabled()) throw new Error(MOCK_WRITE_DISABLED_MESSAGE);

  let updatedCount = 0;
  const rows = [...input.preflight].sort((a, b) =>
    a.competitionId < b.competitionId ? -1 : a.competitionId > b.competitionId ? 1 :
      a.registrationNo < b.registrationNo ? -1 : a.registrationNo > b.registrationNo ? 1 : 0);
  for (let offset = 0; offset < rows.length; offset += 25) {
    let committed = 0;
    let workFinished = false;
    try {
      committed = await getDb().transaction(async tx => {
        let updated = 0;
        for (const { registrationNo, competitionId } of rows.slice(offset, offset + 25)) {
          try {
            await tx.transaction(savepoint => reviewApplicationInTransaction(savepoint, { ...input, id: registrationNo }, competitionId));
            updated++;
          } catch {
            // Roll back this record and its audit, then continue the execution phase.
          }
        }
        workFinished = true;
        return updated;
      });
    } catch (error) {
      const databaseError = error as { code?: string; cause?: { code?: string } };
      const code = databaseError.cause?.code ?? databaseError.code ?? "";
      // Before COMMIT is sent, or for PostgreSQL's explicit abort/constraint
      // errors, this batch contributes no confirmed writes. A lost COMMIT reply
      // is ambiguous and must never be reported as a successful zero-write batch.
      if (workFinished && !/^(23|25|40)/.test(code)) throw new BulkReviewUncertainCommitError(updatedCount);
      continue;
    }
    updatedCount += committed;
  }

  return { updated: updatedCount };
}
