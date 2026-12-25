import { VerifiedTeamRegistrationError, type ApplicationSubmission } from "@/lib/contracts/applications";
import { isCompetitionRegistrationAvailable } from "@/lib/competition-status";
import type { ApplicationStatus } from "@/lib/types";

export type ReviewAction =
  | "submit"
  | "resubmit"
  | "approve"
  | "reject"
  | "withdraw"
  | "cancel"
  | "update";

export const REGISTRATION_TRANSITIONS = Object.freeze({
  draft: Object.freeze(["submitted", "cancelled"] as const),
  submitted: Object.freeze(["approved", "rejected", "withdrawn", "cancelled"] as const),
  approved: Object.freeze(["withdrawn", "cancelled"] as const),
  rejected: Object.freeze(["submitted", "withdrawn", "cancelled"] as const),
  withdrawn: Object.freeze(["submitted", "cancelled"] as const),
  cancelled: Object.freeze([] as const),
} satisfies Record<ApplicationStatus, readonly ApplicationStatus[]>);

export function toNextStatus(
  currentStatus: ApplicationStatus,
  action: ReviewAction,
): ApplicationStatus {
  const candidate: Record<ReviewAction, ApplicationStatus> = {
    submit: "submitted",
    resubmit: "submitted",
    approve: "approved",
    reject: "rejected",
    withdraw: "withdrawn",
    cancel: "cancelled",
    update: "submitted",
  };

  const nextStatus = candidate[action];
  // 报名状态流转必须遵守矩阵（approved 不允许 resubmit 等），防止绕过审核。
  assertRegistrationTransition(currentStatus, nextStatus);
  return nextStatus;
}

// Duplicate protection and command guards share this definition. Withdrawn records are reusable.
export const ACTIVE_REGISTRATION_STATUSES: readonly ApplicationStatus[] = Object.freeze([
  "draft", "submitted", "approved", "rejected",
]);

export function isActiveRegistration(status: ApplicationStatus): boolean {
  return ACTIVE_REGISTRATION_STATUSES.includes(status);
}

export function normalizeSelectedSubTrackKey(value: string | null | undefined) {
  return value?.trim() ?? "";
}

export function assertRegistrationTransition(
  from: ApplicationStatus,
  to: ApplicationStatus,
) {
  const allowedTransitions: readonly ApplicationStatus[] = REGISTRATION_TRANSITIONS[from];
  if (!allowedTransitions.includes(to)) {
    throw new Error(`非法状态流转: ${from} -> ${to}`);
  }
}

type CompetitionRegistrationWindow = {
  status: Parameters<typeof isCompetitionRegistrationAvailable>[0];
  registrationStartAt: Date | null;
  registrationEndAt: Date | null;
};

export function assertCompetitionRegistrationWindow(
  competition: CompetitionRegistrationWindow,
  action: "submit" | "resubmit" | "withdraw",
  now = new Date(),
) {
  if (!isCompetitionRegistrationAvailable(competition.status)) {
    throw new Error(
      action === "withdraw"
        ? "当前比赛阶段不允许撤回报名。"
        : "当前比赛不在报名阶段。",
    );
  }
  if (competition.registrationStartAt && now < competition.registrationStartAt) {
    throw new Error("报名尚未开始。");
  }
  if (competition.registrationEndAt && now > competition.registrationEndAt) {
    throw new Error(
      action === "withdraw" ? "报名已截止，不能撤回报名。" : "报名已截止。",
    );
  }
}

// Safe business validation failures that HTTP and Action adapters may show to applicants.
export class RegistrationInputError extends Error {}

export function assertApplicationInputForCompetition(
  competition: { registrationMode: string; maxTeamSize: number | null; minTeamSize: number | null; maxAdvisors: number | null;
    advisorsRequired: boolean | null; subTracksJson: string[] | null },
  input: ApplicationSubmission & { teamId?: string },
) {
  const expectedMode = competition.registrationMode === "team" ? "team" : "individual";
  if (input.mode !== expectedMode) throw new RegistrationInputError("报名模式与比赛配置不一致。");
  const availableSubTracks = competition.subTracksJson ?? [];
  if (availableSubTracks.length > 0 && !input.selectedSubTrack?.trim()) throw new RegistrationInputError("请选择子赛道。");
  if (input.selectedSubTrack && !availableSubTracks.includes(input.selectedSubTrack)) throw new RegistrationInputError("所选子赛道不存在。");
  const maxTeamSize = competition.maxTeamSize ?? (expectedMode === "team" ? 5 : 1);
  if (input.mode === "team") {
    if (!input.teamName?.trim()) throw new RegistrationInputError("团队报名必须填写团队名称。");
    const minTeamSize = competition.minTeamSize ?? 2;
    const size = 1 + (input.teamMembers?.length ?? 0);
    if (size < minTeamSize) {
      if (input.teamId) throw new VerifiedTeamRegistrationError(422, "MEMBERS_INVALID", `至少需要 ${minTeamSize} 名已确认成员（含队长）才能报名。`);
      throw new RegistrationInputError(`团队报名至少填写 ${minTeamSize - 1} 名队员信息。`);
    }
    if (size > maxTeamSize) throw new RegistrationInputError(`队伍总人数不能超过 ${maxTeamSize} 人。`);
  } else if ((input.teamMembers?.length ?? 0) > 0 || input.teamName?.trim()) {
    throw new RegistrationInputError("个人报名不能包含团队信息。");
  }
  assertAdvisorCount(competition, input.advisors?.length ?? 0);
  return maxTeamSize;
}

export function assertAdvisorCount(competition: { advisorsRequired: boolean | null; maxAdvisors: number | null }, advisorCount: number) {
  if (competition.advisorsRequired && advisorCount === 0) throw new RegistrationInputError("本比赛要求必须填写至少一位指导老师信息。");
  const maxAdvisors = competition.maxAdvisors ?? 2;
  if (advisorCount > maxAdvisors) throw new RegistrationInputError(`指导老师人数不能超过 ${maxAdvisors} 人。`);
}
