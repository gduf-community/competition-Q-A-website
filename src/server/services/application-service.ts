import type { UserRole } from "@/lib/types";
import {
  sanitizeOptionalText,
  sanitizePlainText,
} from "@/lib/security/text-sanitize";
import {
  bulkReviewApplications,
  getApplicationById,
  type SubmitApplicationInput,
  reviewApplication,
  submitApplication,
  updateApplication,
} from "@/server/repositories/application-repository";
import {
  assertCanReviewApplications,
  type PermissionActor,
} from "@/server/permissions/competition-permissions";
import {
  assertRegistrationTransition,
  type ReviewAction,
  toNextStatus,
} from "@/server/services/application-status-service";

export async function submitApplicationService(input: SubmitApplicationInput) {
  const normalizedInput: SubmitApplicationInput = {
    ...input,
    applicantName: sanitizePlainText(input.applicantName, {
      allowNewline: false,
    }),
    studentId: sanitizePlainText(input.studentId, { allowNewline: false }),
    college: sanitizePlainText(input.college, { allowNewline: false }),
    major: sanitizePlainText(input.major, { allowNewline: false }),
    grade: sanitizePlainText(input.grade, { allowNewline: false }),
    phone: sanitizePlainText(input.phone, { allowNewline: false }),
    email: sanitizePlainText(input.email, { allowNewline: false }),
    selectedSubTrack:
      sanitizeOptionalText(input.selectedSubTrack, {
        allowNewline: false,
        emptyToNull: true,
      }) ?? undefined,
    statement: sanitizeOptionalText(input.statement, {
      allowNewline: false,
      emptyToNull: true,
    }) ?? undefined,
    teamName:
      sanitizeOptionalText(input.teamName, {
        allowNewline: false,
        emptyToNull: true,
      }) ?? undefined,
    teamMembers: input.teamMembers?.map((member) => ({
      name: sanitizePlainText(member.name, { allowNewline: false }),
      studentId: sanitizePlainText(member.studentId, { allowNewline: false }),
      college: sanitizePlainText(member.college, { allowNewline: false }),
      major: sanitizePlainText(member.major, { allowNewline: false }),
      grade: sanitizePlainText(member.grade, { allowNewline: false }),
      phone: sanitizePlainText(member.phone, { allowNewline: false }),
      email: sanitizePlainText(member.email, { allowNewline: false }),
    })),
    advisor: input.advisor
      ? {
          name: sanitizePlainText(input.advisor.name, { allowNewline: false }),
          college: sanitizePlainText(input.advisor.college, { allowNewline: false }),
          major: sanitizePlainText(input.advisor.major, { allowNewline: false }),
          phone: sanitizePlainText(input.advisor.phone, { allowNewline: false }),
          email: sanitizePlainText(input.advisor.email, { allowNewline: false }),
        }
      : undefined,
  };

  return submitApplication(normalizedInput);
}

export async function updateApplicationService(
  id: string,
  input: SubmitApplicationInput,
) {
  const normalizedInput: SubmitApplicationInput = {
    ...input,
    applicantName: sanitizePlainText(input.applicantName, {
      allowNewline: false,
    }),
    studentId: sanitizePlainText(input.studentId, { allowNewline: false }),
    college: sanitizePlainText(input.college, { allowNewline: false }),
    major: sanitizePlainText(input.major, { allowNewline: false }),
    grade: sanitizePlainText(input.grade, { allowNewline: false }),
    phone: sanitizePlainText(input.phone, { allowNewline: false }),
    email: sanitizePlainText(input.email, { allowNewline: false }),
    selectedSubTrack:
      sanitizeOptionalText(input.selectedSubTrack, {
        allowNewline: false,
        emptyToNull: true,
      }) ?? undefined,
    statement: sanitizeOptionalText(input.statement, {
      allowNewline: false,
      emptyToNull: true,
    }) ?? undefined,
    teamName:
      sanitizeOptionalText(input.teamName, {
        allowNewline: false,
        emptyToNull: true,
      }) ?? undefined,
    teamMembers: input.teamMembers?.map((member) => ({
      name: sanitizePlainText(member.name, { allowNewline: false }),
      studentId: sanitizePlainText(member.studentId, { allowNewline: false }),
      college: sanitizePlainText(member.college, { allowNewline: false }),
      major: sanitizePlainText(member.major, { allowNewline: false }),
      grade: sanitizePlainText(member.grade, { allowNewline: false }),
      phone: sanitizePlainText(member.phone, { allowNewline: false }),
      email: sanitizePlainText(member.email, { allowNewline: false }),
    })),
    advisor: input.advisor
      ? {
          name: sanitizePlainText(input.advisor.name, { allowNewline: false }),
          college: sanitizePlainText(input.advisor.college, { allowNewline: false }),
          major: sanitizePlainText(input.advisor.major, { allowNewline: false }),
          phone: sanitizePlainText(input.advisor.phone, { allowNewline: false }),
          email: sanitizePlainText(input.advisor.email, { allowNewline: false }),
        }
      : undefined,
  };

  return updateApplication(id, normalizedInput);
}

interface ReviewServiceInput {
  id: string;
  competitionId: string;
  action: ReviewAction;
  operator: {
    userId?: string;
    name: string;
    role: UserRole;
    scopedCompetitionIds?: string[];
  };
  comment: string;
  currentStatus:
    | "draft"
    | "submitted"
    | "approved"
    | "rejected"
    | "withdrawn"
    | "cancelled";
}

export async function reviewApplicationService(input: ReviewServiceInput) {
  const actor: PermissionActor = {
    role: input.operator.role,
    scopedCompetitionIds: input.operator.scopedCompetitionIds,
  };
  assertCanReviewApplications(actor, input.competitionId);
  const nextStatus = toNextStatus(input.currentStatus, input.action);
  assertRegistrationTransition(input.currentStatus, nextStatus);
  return reviewApplication(
    input.id,
    nextStatus,
    {
      userId: input.operator.userId,
      name: input.operator.name,
      role:
        input.operator.role === "super_admin" ? "super_admin" : "competition_admin",
    },
    sanitizePlainText(input.comment),
  );
}

interface BulkReviewServiceInput {
  ids: string[];
  competitionId?: string;
  action: Extract<ReviewAction, "approve" | "reject" | "withdraw" | "cancel">;
  operator: {
    userId?: string;
    name: string;
    role: UserRole;
    scopedCompetitionIds?: string[];
  };
  comment: string;
}

export async function bulkReviewApplicationsService(input: BulkReviewServiceInput) {
  const actor: PermissionActor = {
    role: input.operator.role,
    scopedCompetitionIds: input.operator.scopedCompetitionIds,
  };
  assertCanReviewApplications(actor, input.competitionId);
  const sanitizedComment = sanitizePlainText(input.comment);

  for (const id of input.ids) {
    const application = await getApplicationById(id);
    if (!application) {
      throw new Error(`报名记录不存在：${id}`);
    }

    if (input.competitionId && application.competitionId !== input.competitionId) {
      throw new Error(`报名 ${id} 不属于当前筛选比赛，已拒绝批量操作`);
    }

    assertCanReviewApplications(actor, application.competitionId);
    toNextStatus(application.status, input.action);
  }

  const nextStatusMap = {
    approve: "approved",
    reject: "rejected",
    withdraw: "withdrawn",
    cancel: "cancelled",
  } as const;

  const toStatus = nextStatusMap[input.action];
  return bulkReviewApplications({
    ids: input.ids,
    toStatus,
    operator: {
      userId: input.operator.userId,
      name: input.operator.name,
      role:
        input.operator.role === "super_admin" ? "super_admin" : "competition_admin",
    },
    comment: sanitizedComment,
  });
}
