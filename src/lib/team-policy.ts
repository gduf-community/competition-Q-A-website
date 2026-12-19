import type { TeamApplicationStatus } from "@/lib/contracts/teams";
import { isTeamEnrollmentEnabled, isTeamWindowOpen, type TeamWindow } from "@/lib/competition-team-enrollment";
import { normalizeSelectedSubTrackKey } from "@/lib/registration-policy";

export const TEAM_POLICY_VERSION = "team-v2";
export const pendingTeamStatuses: TeamApplicationStatus[] = ["pending_leader_review", "pending_admin_review"];
export class TeamError extends Error {
  constructor(readonly code: string, message: string, readonly status: 403 | 404 | 409 | 422 | 503) { super(message); }
}
export function assertTeamEnrollmentEnabled(competitionId: string) {
  if (!isTeamEnrollmentEnabled(competitionId)) throw new TeamError("SERVICE_UNAVAILABLE", "该比赛尚未开放组队。", 503);
}
export function teamScopeKey(competitionId: string, subTrack?: string | null) {
  return competitionId.toLowerCase() + ":" + normalizeSelectedSubTrackKey(subTrack);
}
export function assertTeamWindow(competition: TeamWindow, now = new Date()) {
  if (competition.registrationMode !== "team") throw new TeamError("MODE_UNSUPPORTED", "该比赛不支持团队组队。", 422);
  if (!isTeamWindowOpen(competition, now)) {
    throw new TeamError("REGISTRATION_CLOSED", "当前不在组队开放时间内。", 409);
  }
}
export function nextTeamApplicationStatus(current: TeamApplicationStatus, action: "cancel" | "leader_approve" | "leader_reject" | "expire"): TeamApplicationStatus {
  // A pending second review from v1 now needs the captain's final decision.
  if (pendingTeamStatuses.includes(current)) {
    if (action === "cancel") return "cancelled";
    if (action === "expire") return "expired";
    if (action === "leader_approve") return "approved";
    if (action === "leader_reject") return "rejected_by_leader";
  }
  throw new TeamError("STATE_CONFLICT", "申请状态已变化，请刷新后重试。", 409);
}
export function assertTeamVersion(actual: number, expected: number) {
  if (actual !== expected) throw new TeamError("STALE_VERSION", "记录已变化，请刷新后重试。", 409);
}
