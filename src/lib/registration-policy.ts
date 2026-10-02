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

const allowedTransitions: Record<ApplicationStatus, ApplicationStatus[]> = {
  draft: ["submitted", "cancelled"],
  submitted: ["approved", "rejected", "withdrawn", "cancelled"],
  approved: ["rejected", "withdrawn", "cancelled"],
  rejected: ["submitted", "withdrawn", "cancelled"],
  withdrawn: ["submitted", "approved", "rejected", "cancelled"],
  cancelled: [],
};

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
  if (!allowedTransitions[currentStatus].includes(nextStatus)) {
    throw new Error(`非法状态流转: ${currentStatus} -> ${nextStatus}`);
  }
  return nextStatus;
}

export function isActiveRegistration(status: ApplicationStatus): boolean {
  return (
    status === "draft" ||
    status === "submitted" ||
    status === "approved" ||
    status === "rejected"
  );
}

export function assertRegistrationTransition(
  from: ApplicationStatus,
  to: ApplicationStatus,
) {
  if (!allowedTransitions[from].includes(to)) {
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

