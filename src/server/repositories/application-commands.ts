import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { isCompetitionRegistrationAvailable } from "@/lib/competition-status";
import type { ApplicationSubmission } from "@/lib/contracts/applications";
import type { ApplicationStatus } from "@/lib/types";
import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { competitions, registrationAuditLogs, registrationFormFields, registrationForms,
  registrationFormVersions, registrations, registrationTeamMembers, registrationRevisions, users } from "@/lib/db/schema";
import { assertRegistrationTransition, isActiveRegistration, assertCompetitionRegistrationWindow } from "@/lib/registration-policy";
import { buildProtectedSnapshotFields, buildProtectedTeamMemberFields,
  resolveStoredEmail, resolveStoredPhone, resolveStoredStudentNo } from "@/lib/security/personal-data";

type RegistrationStatus = ApplicationStatus;
type DbTx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
const ACTIVE_REGISTRATION_STATUSES: RegistrationStatus[] = ["draft", "submitted", "approved", "rejected"];
const MOCK_WRITE_DISABLED_MESSAGE = "数据库未配置，写操作已禁用。";

export type SubmitApplicationInput = ApplicationSubmission & { applicantUserId?: string };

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
      .returning();
    form = created[0];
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
    .returning();

  const version = createdVersion[0];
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
    const competition = await tx.query.competitions.findFirst({
      where: eq(competitions.id, input.competitionId),
    });
    if (!competition) {
      throw new Error("比赛不存在。");
    }
    assertCompetitionRegistrationWindow(competition, "submit");
    if (!isCompetitionRegistrationAvailable(competition.status)) {
      throw new Error("当前比赛不在报名阶段。");
    }

    const expectedMode = competition.registrationMode === "team" ? "team" : "individual";
    if (input.mode !== expectedMode) {
      throw new Error("报名模式与比赛配置不一致。");
    }

    const availableSubTracks = competition.subTracksJson ?? [];
    if (availableSubTracks.length > 0 && !input.selectedSubTrack?.trim()) {
      throw new Error("请选择子赛道。");
    }
    if (
      input.selectedSubTrack &&
      !availableSubTracks.includes(input.selectedSubTrack)
    ) {
      throw new Error("所选子赛道不存在。");
    }

    const competitionMaxTeamSize =
      competition.maxTeamSize ?? (competition.registrationMode === "team" ? 5 : 1);

    if (input.mode === "team") {
      if (!input.teamName?.trim()) {
        throw new Error("团队报名必须填写团队名称。");
      }
      const additionalTeamMemberCount = input.teamMembers?.length ?? 0;
      if (additionalTeamMemberCount < 1) {
        throw new Error("团队报名至少填写 1 名队员信息。");
      }

      const totalTeamSize = 1 + additionalTeamMemberCount;
      if (totalTeamSize > competitionMaxTeamSize) {
        throw new Error(`队伍总人数不能超过 ${competitionMaxTeamSize} 人。`);
      }
    } else if ((input.teamMembers?.length ?? 0) > 0 || input.teamName?.trim()) {
      throw new Error("个人报名不能包含团队信息。");
    }

    if (
      competition.advisorsRequired &&
      (!input.advisors || input.advisors.length === 0)
    ) {
      throw new Error("本比赛要求必须填写至少一位指导老师信息。");
    }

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

    const payload = {
      applicantName: input.applicantName,
      college: input.college,
      major: input.major,
      grade: input.grade,
      selectedSubTrack: input.selectedSubTrack ?? null,
      statement: input.statement,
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
      userId: applicant.id,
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

    if (input.mode === "team") {
      await tx.insert(registrationTeamMembers).values([
        {
          registrationId: registration.id,
          sortOrder: 0,
          isLeader: true,
          memberRole: "leader",
          name: input.applicantName,
          college: input.college,
          major: input.major,
          grade: input.grade,
          memberPayloadJson: {
            source: "registration_submit",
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
          registrationId: registration.id,
          sortOrder: index + 1,
          isLeader: false,
          memberRole: "member",
          name: member.name,
          college: member.college,
          major: member.major,
          grade: member.grade,
          memberPayloadJson: {
            source: "registration_submit",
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
          registrationId: registration.id,
          sortOrder: baseSortOrder + index,
          isLeader: false,
          memberRole: "advisor",
          name: advisor.name,
          college: advisor.college,
          major: advisor.major,
          memberPayloadJson: {
            source: "registration_submit",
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
    const current = await tx.query.registrations.findFirst({
      where: eq(registrations.registrationNo, id),
    });
    if (!current) {
      throw new Error("报名记录不存在。");
    }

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

    const competition = await tx.query.competitions.findFirst({
      where: eq(competitions.id, current.competitionId),
    });
    if (!competition) {
      throw new Error("比赛不存在。");
    }

    assertCompetitionRegistrationWindow(competition, "resubmit");
    const expectedMode = competition.registrationMode === "team" ? "team" : "individual";
    if (current.applyMode !== expectedMode) {
      throw new Error("原报名模式与比赛当前配置不一致，请联系管理员处理。");
    }
    if (expectedMode === "team" && !input.teamName?.trim()) {
      throw new Error("团队报名必须填写团队名称。");
    }
    if (
      expectedMode === "individual" &&
      ((input.teamMembers?.length ?? 0) > 0 || input.teamName?.trim())
    ) {
      throw new Error("个人报名不能包含团队信息。");
    }

    if (
      competition.advisorsRequired &&
      (!input.advisors || input.advisors.length === 0)
    ) {
      throw new Error("本比赛要求必须填写至少一位指导老师信息。");
    }

    const availableSubTracks = competition.subTracksJson ?? [];
    if (availableSubTracks.length > 0 && !input.selectedSubTrack?.trim()) {
      throw new Error("请选择子赛道。");
    }
    if (
      input.selectedSubTrack &&
      !availableSubTracks.includes(input.selectedSubTrack)
    ) {
      throw new Error("所选子赛道不存在。");
    }

    const competitionMaxTeamSize =
      competition.maxTeamSize ?? (competition.registrationMode === "team" ? 5 : 1);

    if (input.mode === "team") {
      const additionalTeamMemberCount = input.teamMembers?.length ?? 0;
      if (additionalTeamMemberCount < 1) {
        throw new Error("团队报名至少填写 1 名队员信息。");
      }
      const totalTeamSize = 1 + additionalTeamMemberCount;
      if (totalTeamSize > competitionMaxTeamSize) {
        throw new Error(`队伍总人数不能超过 ${competitionMaxTeamSize} 人。`);
      }
    }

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
      userId: applicant.id,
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

    if (input.mode === "team") {
      await tx.insert(registrationTeamMembers).values([
        {
          registrationId: current.id,
          sortOrder: 0,
          isLeader: true,
          memberRole: "leader",
          name: input.applicantName,
          college: input.college,
          major: input.major,
          grade: input.grade,
          memberPayloadJson: {
            source: "registration_update",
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
          registrationId: current.id,
          sortOrder: index + 1,
          isLeader: false,
          memberRole: "member",
          name: member.name,
          college: member.college,
          major: member.major,
          grade: member.grade,
          memberPayloadJson: {
            source: "registration_update",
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
          registrationId: current.id,
          sortOrder: baseSortOrder + index,
          isLeader: false,
          memberRole: "advisor",
          name: advisor.name,
          college: advisor.college,
          major: advisor.major,
          memberPayloadJson: {
            source: "registration_update",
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
    const current = await tx.query.registrations.findFirst({
      where: eq(registrations.registrationNo, input.id),
    });
    if (!current) {
      throw new Error("报名记录不存在。");
    }

    if (current.applicantUserId !== input.applicantUserId) {
      throw new Error("无权撤回该报名记录。");
    }

    const competition = await tx.query.competitions.findFirst({
      where: eq(competitions.id, current.competitionId),
    });
    if (!competition) {
      throw new Error("比赛不存在。");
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
    const current = await tx.query.registrations.findFirst({
      where: eq(registrations.registrationNo, input.id),
    });
    if (!current) {
      throw new Error("报名记录不存在。");
    }

    if (current.applicantUserId !== input.applicantUserId) {
      throw new Error("无权删除该报名记录。");
    }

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

export async function reviewApplication(
  id: string,
  toStatus: RegistrationStatus,
  operator: { userId?: string; role: "super_admin" | "competition_admin"; name: string },
  comment: string,
) {
  if (!isDatabaseConfigured()) {
    throw new Error(MOCK_WRITE_DISABLED_MESSAGE);
  }

  const db = getDb();
  await db.transaction(async (tx) => {
    const current = await tx.query.registrations.findFirst({
      where: eq(registrations.registrationNo, id),
    });
    if (!current) {
      throw new Error("报名记录不存在。");
    }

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

export async function bulkReviewApplications(input: {
  ids: string[];
  toStatus: RegistrationStatus;
  operator: { userId?: string; role: "super_admin" | "competition_admin"; name: string };
  comment: string;
}) {
  if (!isDatabaseConfigured()) {
    throw new Error(MOCK_WRITE_DISABLED_MESSAGE);
  }

  if (input.ids.length === 0) {
    return { updated: 0 };
  }

  let updatedCount = 0;
  for (const id of input.ids) {
    try {
      await reviewApplication(id, input.toStatus, input.operator, input.comment);
      updatedCount += 1;
    } catch {
      // Continue for other records in batch mode.
    }
  }

  return { updated: updatedCount };
}

