import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { ApplicationSubmission } from "@/lib/contracts/applications";
import { assertCanReviewApplications } from "@/server/permissions/competition-permissions";
import type { ApplicationStatus, UserRole } from "@/lib/types";
import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { competitions, registrationAuditLogs, registrationFormFields, registrationForms,
  registrationFormVersions, registrations, registrationTeamMembers, registrationRevisions, users } from "@/lib/db/schema";
import { assertRegistrationTransition, isActiveRegistration, assertCompetitionRegistrationWindow, assertApplicationInputForCompetition, toNextStatus, type ReviewAction } from "@/lib/registration-policy";
import { buildProtectedSnapshotFields, buildProtectedTeamMemberFields,
  resolveStoredEmail, resolveStoredPhone, resolveStoredStudentNo } from "@/lib/security/personal-data";

type RegistrationStatus = ApplicationStatus;
type DbTx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
const ACTIVE_REGISTRATION_STATUSES: RegistrationStatus[] = ["draft", "submitted", "approved", "rejected"];
const MOCK_WRITE_DISABLED_MESSAGE = "数据库未配置，写操作已禁用。";

export type SubmitApplicationInput = ApplicationSubmission & { applicantUserId?: string };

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

function buildApplicationSnapshots(input: SubmitApplicationInput, applicantId: string, now: Date) {
  const payload = {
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

  return { payload, applicantSnapshot, teamSnapshot };
}

async function insertApplicationMembers(tx: DbTx, registrationId: string, input: SubmitApplicationInput, source: "registration_submit" | "registration_update") {
  if (input.mode === "team") {
    await tx.insert(registrationTeamMembers).values([
      {
        registrationId: registrationId,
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
        sortOrder: index + 1,
        isLeader: false,
        memberRole: "member",
        name: member.name,
        college: member.college,
        major: member.major,
        grade: member.grade,
        memberPayloadJson: {
          source: source,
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

function normalizeSelectedSubTrackKey(value: string | null | undefined) {
  return value?.trim() ?? "";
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

async function ensureCompetitionFormVersion(
  tx: DbTx,
  competitionId: string,
  mode: SubmitApplicationInput["mode"],
  maxTeamSize: number,
  createdBy: string,
) {
  const expectedApplyMode = mode === "team" ? "team" : "individual";
  const expectedMaxTeamSize = mode === "team" ? Math.max(1, maxTeamSize) : 1;

  let form = await tx.query.registrationForms.findFirst({
    where: eq(registrationForms.competitionId, competitionId),
  });

  if (!form) {
    const created = await tx
      .insert(registrationForms)
      .values({
        competitionId,
        status: "published",
        applyMode: expectedApplyMode,
        maxTeamSize: expectedMaxTeamSize,
        createdBy,
      })
      .onConflictDoNothing()
      .returning();
    form = created[0] ?? await tx.query.registrationForms.findFirst({ where: eq(registrationForms.competitionId, competitionId) });
  } else if (
    form.applyMode !== expectedApplyMode ||
    form.maxTeamSize !== expectedMaxTeamSize
  ) {
    const updated = await tx
      .update(registrationForms)
      .set({
        applyMode: expectedApplyMode,
        maxTeamSize: expectedMaxTeamSize,
        updatedAt: new Date(),
      })
      .where(eq(registrationForms.id, form.id))
      .returning();
    form = updated[0] ?? form;
  }

  if (!form) {
    throw new Error("初始化报名表失败。");
  }

  if (form.currentVersionId) {
    const currentVersion = await tx.query.registrationFormVersions.findFirst({
      where: eq(registrationFormVersions.id, form.currentVersionId),
    });
    if (currentVersion) {
      return currentVersion.id;
    }
  }

  const latestVersion = await tx.query.registrationFormVersions.findFirst({
    where: eq(registrationFormVersions.formId, form.id),
    orderBy: desc(registrationFormVersions.versionNo),
  });

  if (latestVersion) {
    await tx
      .update(registrationForms)
      .set({
        currentVersionId: latestVersion.id,
        status: "published",
        updatedAt: new Date(),
      })
      .where(eq(registrationForms.id, form.id));
    return latestVersion.id;
  }

  const createdVersion = await tx
    .insert(registrationFormVersions)
    .values({
      formId: form.id,
      versionNo: 1,
      status: "active",
      changeNote: "MVP default version",
      publishedAt: new Date(),
      createdBy,
    })
    .onConflictDoNothing()
    .returning();

  const version = createdVersion[0] ?? await tx.query.registrationFormVersions.findFirst({
    where: eq(registrationFormVersions.formId, form.id), orderBy: desc(registrationFormVersions.versionNo),
  });
  if (!version) {
    throw new Error("初始化报名表版本失败。");
  }

  await tx
    .insert(registrationFormFields)
    .values([
      {
        formVersionId: version.id,
        fieldKey: "applicant_name",
        label: "Applicant Name",
        fieldType: "text",
        scope: "registration",
        isRequired: true,
        displayOrder: 1,
        exportOrder: 1,
        exportLabel: "Applicant Name",
      },
      {
        formVersionId: version.id,
        fieldKey: "college",
        label: "College",
        fieldType: "text",
        scope: "registration",
        isRequired: true,
        displayOrder: 2,
        exportOrder: 2,
        exportLabel: "College",
      },
      {
        formVersionId: version.id,
        fieldKey: "major",
        label: "Major",
        fieldType: "text",
        scope: "registration",
        isRequired: true,
        displayOrder: 3,
        exportOrder: 3,
        exportLabel: "Major",
      },
      {
        formVersionId: version.id,
        fieldKey: "grade",
        label: "Grade",
        fieldType: "text",
        scope: "registration",
        isRequired: true,
        displayOrder: 4,
        exportOrder: 4,
        exportLabel: "Grade",
      },
    ])
    .onConflictDoNothing();

  await tx
    .update(registrationForms)
    .set({
      currentVersionId: version.id,
      status: "published",
      updatedAt: new Date(),
    })
    .where(eq(registrationForms.id, form.id));

  return version.id;
}

function mapReviewAction(toStatus: RegistrationStatus) {
  if (toStatus === "approved") return "approve";
  if (toStatus === "rejected") return "reject";
  if (toStatus === "withdrawn") return "withdraw";
  if (toStatus === "cancelled") return "cancel";
  return "submit";
}

export async function submitApplication(input: SubmitApplicationInput) {
  if (!isDatabaseConfigured()) {
    throw new Error(MOCK_WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  const insertedNo = await db.transaction(async (tx) => {
    const competition = await lockCompetitionForRegistration(tx, input.competitionId);
    assertCompetitionRegistrationWindow(competition, "submit");
    const competitionMaxTeamSize = assertApplicationInputForCompetition(competition, input);

    const applicant = await ensureApplicantUser(tx, input);
    input = applyCanonicalApplicantProfile(input, applicant);

    const duplicated = await tx.query.registrations.findFirst({
      where: and(
        eq(registrations.competitionId, input.competitionId),
        eq(registrations.applicantUserId, applicant.id),
        inArray(registrations.status, ACTIVE_REGISTRATION_STATUSES),
        matchSelectedSubTrack(input.selectedSubTrack),
      ),
    });
    if (duplicated && isActiveRegistration(duplicated.status)) {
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

    const { payload, applicantSnapshot, teamSnapshot } = buildApplicationSnapshots(input, applicant.id, now);

    const created = await tx
      .insert(registrations)
      .values({
        registrationNo,
        competitionId: input.competitionId,
        formVersionId,
        applicantUserId: applicant.id,
        applyMode: input.mode,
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
      registrationId: registration.id,
      fromStatus: "submitted",
      toStatus: "submitted",
      action: "submit",
      operatorUserId: applicant.id,
      operatorRole: "student_user",
      comment: "学生提交报名。",
    });

    return registrationNo;
  });

  return insertedNo;
}

export async function updateApplication(
  id: string,
  input: SubmitApplicationInput,
) {
  if (!isDatabaseConfigured()) {
    throw new Error(MOCK_WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  await db.transaction(async (tx) => {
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


    assertCompetitionRegistrationWindow(competition, "resubmit");
    assertApplicationInputForCompetition(competition, input);

    const applicant = await ensureApplicantUser(tx, input);
    input = applyCanonicalApplicantProfile(input, applicant);

    const duplicated = await tx.query.registrations.findFirst({
      where: and(
        eq(registrations.competitionId, current.competitionId),
        eq(registrations.applicantUserId, applicant.id),
        ne(registrations.id, current.id),
        inArray(registrations.status, ACTIVE_REGISTRATION_STATUSES),
        matchSelectedSubTrack(input.selectedSubTrack),
      ),
    });
    if (duplicated && isActiveRegistration(duplicated.status)) {
      throw new Error(duplicateRegistrationErrorMessage(input.selectedSubTrack));
    }

    const now = new Date();
    const newRevisionNo = current.revisionNo + 1;

    const { payload, applicantSnapshot, teamSnapshot } = buildApplicationSnapshots(input, applicant.id, now);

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
      registrationId: current.id,
      fromStatus: current.status,
      toStatus: "submitted",
      action: "resubmit",
      operatorUserId: applicant.id,
      operatorRole: "student_user",
      comment: "学生修改报名信息后重新提交。",
    });
  });

  return id;
}

export async function withdrawApplicationByApplicant(input: {
  id: string;
  applicantUserId: string;
  comment?: string;
}) {
  if (!isDatabaseConfigured()) {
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
  if (!isDatabaseConfigured()) {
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
  operator: { userId?: string; role: UserRole; roles?: UserRole[]; scopedCompetitionIds?: string[]; name: string };
  comment: string;
}

export async function reviewApplication(input: ReviewApplicationCommandInput) {
  const { id, operator, comment } = input;
  if (!isDatabaseConfigured()) {
    throw new Error(MOCK_WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  await db.transaction(async (tx) => {
    const { current, competition } = await lockRegistrationForCommand(tx, id);

    if (input.competitionId && current.competitionId !== input.competitionId) throw new Error("报名不属于当前筛选比赛。");
    assertCanReviewApplications(operator, current.competitionId);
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
      registrationId: current.id,
      fromStatus: current.status,
      toStatus,
      action: mapReviewAction(toStatus),
      operatorUserId: operator.userId ?? null,
      operatorRole: operator.role,
      comment,
    });
  });

  return id;
}

export async function bulkReviewApplications(input: Omit<ReviewApplicationCommandInput, "id"> & { ids: string[] }) {
  if (!isDatabaseConfigured()) {
    throw new Error(MOCK_WRITE_DISABLED_MESSAGE);
  }

  if (input.ids.length === 0) {
    return { updated: 0 };
  }

  let updatedCount = 0;
  for (const id of input.ids) {
    try {
      await reviewApplication({ ...input, id });
      updatedCount += 1;
    } catch {
      // Continue for other records in batch mode.
    }
  }

  return { updated: updatedCount };
}
