import type { TeamApplicationStatus } from "@/lib/contracts/teams";
import { normalizeSelectedSubTrackKey } from "@/lib/registration-policy";

export const TEAM_POLICY_VERSION = "team-v1";
export class TeamError extends Error {
  constructor(readonly code: string, message: string, readonly status: 403 | 404 | 409 | 422 | 503) { super(message); }
}
export function isTeamEnrollmentEnabled(competitionId: string) {
  const enabled = process.env.TEAM_ENROLLMENT_ENABLED === "true";
  const competitions = (process.env.TEAM_ENROLLMENT_COMPETITION_IDS ?? "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
  return enabled && competitions.includes(competitionId.toLowerCase());
}
export function assertTeamEnrollmentEnabled(competitionId: string) {
  if (!isTeamEnrollmentEnabled(competitionId)) throw new TeamError("SERVICE_UNAVAILABLE", "该比赛尚未开放组队。", 503);
}
export function teamScopeKey(competitionId: string, subTrack?: string | null) {
  return competitionId.toLowerCase() + ":" + normalizeSelectedSubTrackKey(subTrack);
}
export function assertTeamWindow(competition: {status: string; registrationMode: string; registrationStartAt: Date | null; registrationEndAt: Date | null}, now = new Date()) {
  if (competition.registrationMode !== "team") throw new TeamError("MODE_UNSUPPORTED", "该比赛不支持团队组队。", 422);
  if (competition.status !== "registration_open" || (competition.registrationStartAt && now < competition.registrationStartAt) ||
      (competition.registrationEndAt && now >= competition.registrationEndAt)) {
    throw new TeamError("REGISTRATION_CLOSED", "当前不在组队开放时间内。", 409);
  }
}
export function nextTeamApplicationStatus(current: TeamApplicationStatus, action: "cancel" | "leader_approve" | "leader_reject" | "admin_approve" | "admin_reject" | "expire"): TeamApplicationStatus {
  if ((current === "pending_leader_review" || current === "pending_admin_review") && action === "cancel") return "cancelled";
  if ((current === "pending_leader_review" || current === "pending_admin_review") && action === "expire") return "expired";
  if (current === "pending_leader_review" && action === "leader_approve") return "pending_admin_review";
  if (current === "pending_leader_review" && action === "leader_reject") return "rejected_by_leader";
  if (current === "pending_admin_review" && action === "admin_approve") return "approved";
  if (current === "pending_admin_review" && action === "admin_reject") return "rejected_by_admin";
  throw new TeamError("STATE_CONFLICT", "申请状态已变化，请刷新后重试。", 409);
}
export function assertTeamVersion(actual: number, expected: number) {
  if (actual !== expected) throw new TeamError("STALE_VERSION", "记录已变化，请刷新后重试。", 409);
}
