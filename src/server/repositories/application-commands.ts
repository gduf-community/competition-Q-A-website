import { expireTeamPendingApplications } from "./team-repository";
import { randomUUID } from "node:crypto";
import { confirmedRosterSchema, VerifiedTeamRegistrationError } from "@/lib/contracts/applications";
import { assertTeamEnrollmentEnabled, isTeamEnrollmentEnabled, assertTeamWindow, teamScopeKey } from "@/lib/team-policy";
import { ensureCompetitionFormVersion, type RegistrationTransaction as DbTx } from "./application-form-repository";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { ApplicationSubmission } from "@/lib/contracts/applications";
import { assertCanReviewApplications } from "@/server/permissions/competition-permissions";
import type { ApplicationStatus, UserRole } from "@/lib/types";
import { getDb } from "@/lib/db/client";
import { resolveCurrentSessionUser } from "@/lib/auth/session";
import { assertCanReadRegistrationPII } from "@/server/permissions/registration-data-permissions";
import { isDemoDataEnabled } from "@/lib/db/config";
import { competitions, registrationAuditLogs, registrations, registrationTeamMembers, registrationRevisions, users, competitionTeams, teamMemberships, teamActionLogs, registrationCommandReceipts } from "@/lib/db/schema";
import { ACTIVE_REGISTRATION_STATUSES, normalizeSelectedSubTrackKey, assertRegistrationTransition, isActiveRegistration, assertCompetitionRegistrationWindow, assertApplicationInputForCompetition, toNextStatus, type ReviewAction } from "@/lib/registration-policy";
import { buildProtectedSnapshotFields, buildProtectedTeamMemberFields,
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
  if (input.sessionExpiresAt !== undefined && input.sessionExpiresAt <= Date.now() / 1000)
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
function userApplicationFields(user: typeof users.$inferSelect) {
  return { name: user.name, studentId: resolveStoredStudentNo(user) ?? "", college: user.college ?? "",
    major: user.major ?? "", grade: user.grade ?? "", phone: resolveStoredPhone(user) ?? "", email: resolveStoredEmail(user) };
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
  if (!captain || members.some(row => row.user.status !== "active") || members.length < 2 || members.length > team.capacity)
    verifiedError("MEMBERS_INVALID", "请确认至少两名有效成员及队伍人数后再报名。", 422);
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
async function lockRegistrationForCommand(tx: DbTx, id: string) {
  const [identity] = await tx.select({ competitionId: registrations.competitionId }).from(registrations)
    .where(eq(registrations.registrationNo, id)).limit(1);
  if (!identity) throw new Error("报名记录不存在。");
  const competition = await lockCompetitionForRegistration(tx, identity.competitionId);
  const [current] = await tx.select().from(registrations)
    .where(eq(registrations.registrationNo, id)).limit(1).for("update");
  if (!current) throw new Error("报名记录不存在。");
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
    const baseSortOrder = input.mode === "team" ? (input.teamMembers?.length ?? 0) + 1 : 0;
    await tx.insert(registrationTeamMembers).values(
      input.advisors.map((advisor, index) => ({
        registrationId: registrationId,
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

function matchSelectedSubTrack(selectedSubTrack: string | null | undefined) {
  return sql`coalesce(${registrations.payloadJson} ->> 'selectedSubTrack', '') = ${normalizeSelectedSubTrackKey(selectedSubTrack)}`;
}

function duplicateRegistrationErrorMessage(selectedSubTrack: string | null | undefined) {
  return normalizeSelectedSubTrackKey(selectedSubTrack)
    ? "该比赛的该子赛道已存在一条活跃报名记录。"
    : "该比赛未选择子赛道的报名已存在一条活跃记录。";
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

async function ensureApplicantUser(tx: DbTx, input: SubmitApplicationInput) {
  if (!input.applicantUserId) {
    throw new Error("登录会话已失效，请重新登录后重试。");
  }

  const applicant = await tx.query.users.findFirst({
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

function mapReviewAction(toStatus: RegistrationStatus) {
  if (toStatus === "approved") return "approve";
  if (toStatus === "rejected") return "reject";
  if (toStatus === "withdrawn") return "withdraw";
  if (toStatus === "cancelled") return "cancel";
  return "submit";
}

export async function submitApplication(input: SubmitApplicationInput) {
  if (isDemoDataEnabled()) {
    throw new Error(MOCK_WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  const insertedNo = await db.transaction(async (tx) => {
    const competition = await lockCompetitionForRegistration(tx, input.competitionId);
    if (input.mode === "team" && !input.teamId && isTeamEnrollmentEnabled(input.competitionId))
      verifiedError("VERIFIED_TEAM_REQUIRED", "该比赛须由已确认队伍的队长提交报名。", 422);
    if (input.teamId) {
      assertTeamEnrollmentEnabled(input.competitionId);
      await lockVerifiedApplicant(tx, input);
      const receipt = await findVerifiedReceipt(tx, input, "submit");
      if (receipt) return receipt;
      assertTeamWindow(competition);
      input = await prepareVerifiedSubmission(tx, input);
      assertVerifiedSessionTime(input);
      assertTeamWindow(competition);
    }
    assertCompetitionRegistrationWindow(competition, "submit");
    const competitionMaxTeamSize = assertApplicationInputForCompetition(competition, input);

    const applicant = await ensureApplicantUser(tx, input);
    if (!input.teamId) input = applyCanonicalApplicantProfile(input, applicant);

    const duplicated = await tx.query.registrations.findFirst({
      where: and(
        eq(registrations.competitionId, input.competitionId),
        eq(registrations.applicantUserId, applicant.id),
        inArray(registrations.status, [...ACTIVE_REGISTRATION_STATUSES]),
        matchSelectedSubTrack(input.selectedSubTrack),
      ),
    });
    if (duplicated && isActiveRegistration(duplicated.status)) {
      if (input.teamId) verifiedError("ACTIVE_REGISTRATION_CONFLICT", duplicateRegistrationErrorMessage(input.selectedSubTrack));
      throw new Error(duplicateRegistrationErrorMessage(input.selectedSubTrack));
    }

    const formVersionId = await ensureCompetitionFormVersion(
      tx,
      input.competitionId,
      input.mode,
      competitionMaxTeamSize,
      applicant.id,
    );
    const registrationNo = await nextRegistrationNo(tx);
    const now = new Date();

    const { payload, applicantSnapshot, teamSnapshot } = buildApplicationSnapshots(input, applicant.id, now, applicant.analyticsStudentKind);

    const created = await tx
      .insert(registrations)
      .values({
        registrationNo,
        competitionId: input.competitionId,
        formVersionId,
        applicantUserId: applicant.id,
        applyMode: input.mode,
        teamId: input.teamId ?? null,
        teamVersion: input.expectedTeamVersion ?? null,
        membershipSource: input.teamId ? "verified_team" : "legacy_manual",
        status: "submitted",
        revisionNo: 1,
        payloadJson: payload,
        applicantSnapshotJson: applicantSnapshot,
        submittedAt: now,
        latestReviewComment: "已提交，待审核。",
      })
      .returning();

    const registration = created[0];
    if (!registration) {
      throw new Error("创建报名记录失败。");
    }

    await insertApplicationMembers(tx, registration.id, input, "registration_submit");

    await tx.insert(registrationRevisions).values({
      createdAt: now,
      registrationId: registration.id,
      revisionNo: 1,
      actionType: "submit",
      payloadSnapshotJson: payload,
      teamSnapshotJson: teamSnapshot,
      applicantSnapshotJson: applicantSnapshot,
      formVersionId,
      createdBy: applicant.id,
    });

    await tx.insert(registrationAuditLogs).values({
      createdAt: now,
      revisionNo: 1,
      registrationId: registration.id,
      fromStatus: "submitted",
      toStatus: "submitted",
      action: "submit",
      operatorUserId: applicant.id,
      operatorRole: "student_user",
      comment: "学生提交报名。",
    });

    if (input.teamId) {
      await tx.update(competitionTeams).set({ status: "frozen", version: sql`${competitionTeams.version} + 1`, updatedAt: now })
        .where(eq(competitionTeams.id, input.teamId));
      await tx.insert(teamActionLogs).values({ actorId: applicant.id, teamId: input.teamId,
        action: "registration.freeze", fromStatus: input.verifiedTeamStatus, toStatus: "frozen", reason: null,
        requestId: randomUUID(), policyVersion: "team-v1" });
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
    const [identity] = await tx.select().from(registrations).where(eq(registrations.registrationNo, id));
    if (!identity) throw new Error("报名记录不存在。");
    if (identity.teamId) {
      await lockCompetitionForRegistration(tx, identity.competitionId);
      assertTeamEnrollmentEnabled(identity.competitionId);
      await lockVerifiedApplicant(tx, input);
      const receipt = await findVerifiedReceipt(tx, input, "resubmit:" + id);
      if (receipt) return;
      input = await preserveVerifiedSubmission(tx, input, identity);
    } else if (input.teamId) verifiedError("SOURCE_CONFLICT", "历史报名不能改为已确认队伍报名。", 422);
    const { current, competition } = await lockRegistrationForCommand(tx, id);

    if (!input.applicantUserId || current.applicantUserId !== input.applicantUserId) {
      throw new Error("无权修改该报名记录。");
    }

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

    const applicant = input.teamId ? await lockVerifiedApplicant(tx, input) : await ensureApplicantUser(tx, input);
    if (!input.teamId) input = applyCanonicalApplicantProfile(input, applicant);

    const duplicated = await tx.query.registrations.findFirst({
      where: and(
        eq(registrations.competitionId, current.competitionId),
        eq(registrations.applicantUserId, applicant.id),
        ne(registrations.id, current.id),
        inArray(registrations.status, [...ACTIVE_REGISTRATION_STATUSES]),
        matchSelectedSubTrack(input.selectedSubTrack),
      ),
    });
    if (duplicated && isActiveRegistration(duplicated.status)) {
      if (input.teamId) verifiedError("ACTIVE_REGISTRATION_CONFLICT", duplicateRegistrationErrorMessage(input.selectedSubTrack));
      throw new Error(duplicateRegistrationErrorMessage(input.selectedSubTrack));
    }

    const now = new Date();
    const newRevisionNo = current.revisionNo + 1;

    const { payload, applicantSnapshot, teamSnapshot } = buildApplicationSnapshots(input, applicant.id, now, applicant.analyticsStudentKind);

    // Update the registration record
    await tx
      .update(registrations)
      .set({
        payloadJson: payload,
        applicantSnapshotJson: applicantSnapshot,
        status: "submitted",
        revisionNo: newRevisionNo,
        submittedAt: now,
        updatedAt: now,
        latestReviewComment: "已更新报名信息，待审核。",
      })
      .where(eq(registrations.id, current.id));

    // Delete existing team members and advisor, then re-insert
    await tx
      .delete(registrationTeamMembers)
      .where(eq(registrationTeamMembers.registrationId, current.id));

    await insertApplicationMembers(tx, current.id, input, "registration_update");

    // Create revision snapshot
    await tx.insert(registrationRevisions).values({
      createdAt: now,
      registrationId: current.id,
      revisionNo: newRevisionNo,
      actionType: "resubmit",
      payloadSnapshotJson: payload,
      teamSnapshotJson: teamSnapshot,
      applicantSnapshotJson: applicantSnapshot,
      formVersionId: current.formVersionId,
      createdBy: applicant.id,
    });

    // Create audit log
    await tx.insert(registrationAuditLogs).values({
      createdAt: now,
      revisionNo: newRevisionNo,
      registrationId: current.id,
      fromStatus: current.status,
      toStatus: "submitted",
      action: "resubmit",
      operatorUserId: applicant.id,
      operatorRole: "student_user",
      comment: "学生修改报名信息后重新提交。",
    });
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

async function reviewApplicationInTransaction(tx: DbTx, input: ReviewApplicationCommandInput) {
  const { id, operator, comment } = input;
    const { current, competition } = await lockRegistrationForCommand(tx, id);

    if (input.competitionId && current.competitionId !== input.competitionId) throw new Error("报名不属于当前筛选比赛。");
    let reviewer = operator;
    // HTTP callers carry signed session claims; legacy trusted service callers
    // retain their existing actor contract. Refresh on this connection after locks.
    if (operator.sessionVersion !== undefined) {
      if (!operator.userId || !operator.sessionExpiresAt || operator.sessionExpiresAt <= Date.now()) throw new Error("登录会话已失效，请重新登录后重试。");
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
      action: mapReviewAction(toStatus),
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

export async function bulkReviewApplications(input: Omit<ReviewApplicationCommandInput, "id"> & {
  ids: string[]; preflight: Array<{ registrationNo: string; competitionId: string }>;
}) {
  if (isDemoDataEnabled()) {
    throw new Error(MOCK_WRITE_DISABLED_MESSAGE);
  }

  if (input.ids.length === 0) {
    return { updated: 0 };
  }

  let updatedCount = 0;
  const identities = new Map(input.preflight.map(row => [row.registrationNo, row.competitionId]));
  const ids = [...new Set(input.ids)].sort((a, b) => {
    const left = identities.get(a) ?? "", right = identities.get(b) ?? "";
    return left < right ? -1 : left > right ? 1 : a < b ? -1 : a > b ? 1 : 0;
  });
  for (let offset = 0; offset < ids.length; offset += 25) {
    let committed = 0;
    let workFinished = false;
    try {
    committed = await getDb().transaction(async tx => {
      let updated = 0;
      for (const id of ids.slice(offset, offset + 25)) {
        try {
          await tx.transaction(savepoint => reviewApplicationInTransaction(savepoint, { ...input, id }));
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
