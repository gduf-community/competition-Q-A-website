import type { ApplicationRecord } from "@/lib/types";

export interface ApplicationExportRecord extends ApplicationRecord {
  studentNo: string | null;
  phone: string | null;
  email: string | null;
  lastReviewedAt: string;
  revisionNo: number;
  selectedSubTrack: string | null;
  statement: string | null;
  teamMembers: string | null;
}

export interface ApplicationTeamMemberExportRecord {
  applicationId: string;
  competitionId: string;
  competitionTitle: string;
  teamNameOrLeader: string;
  isLeader: boolean;
  memberRole: string | null;
  name: string;
  studentNo: string | null;
  phone: string | null;
  email: string | null;
  college: string | null;
  major: string | null;
  grade: string | null;
}

export function normalizeExportValue(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function applicationExportIdentityKey(item: Pick<ApplicationExportRecord, "competitionId" | "mode" | "selectedSubTrack" | "studentNo" | "applicantName">) {
  return [item.competitionId, item.mode, ...[item.selectedSubTrack, item.studentNo, item.applicantName].map(value => value?.trim().toLowerCase() ?? "")].join("::");
}

export function extractPlainTextField(source: unknown, key: string) {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return null;
  }

  const value = (source as Record<string, unknown>)[key];
  return typeof value === "string" ? normalizeExportValue(value) : null;
}

export function extractTeamName(payload: Record<string, unknown>) {
  const raw = payload.teamName;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

export function extractStatement(payload: Record<string, unknown>) {
  const raw = payload.statement;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

export function extractSelectedSubTrack(payload: Record<string, unknown>) {
  const raw = payload.selectedSubTrack;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

export function extractTeamMemberNames(payload: Record<string, unknown>) {
  const members = payload.teamMembers;
  if (!Array.isArray(members) || members.length === 0) return null;
  return members
    .map((m: { name?: unknown }) => {
      if (m && typeof m === "object" && typeof m.name === "string") {
        return m.name.trim();
      }
      return null;
    })
    .filter((n): n is string => n !== null && n.length > 0)
    .join("、");
}
