import type { ApplicationStatus } from "@/lib/types";
import type { ParticipationBasis } from "./participation-types";

export const participationLimits = Object.freeze({
  defaultPageSize: 20, maxPageSize: 100, maxDays: 3660,
  maxTrendPoints: 3661, maxGroups: 500, maxCompare: 10, maxRelations: 20,
  maxExportResults: 500, maxExportScan: 10_000, maxResponseBytes: 1_048_576,
});
export const participationStatuses: readonly ApplicationStatus[] = ["draft", "submitted", "approved", "rejected", "withdrawn", "cancelled"];

/** Ever-submitted is selected by revision evidence, never by present status. */
export function participationStatusScope(basis: ParticipationBasis, explicit?: readonly ApplicationStatus[]): ApplicationStatus[] {
  if (explicit?.length) return [...new Set(explicit)];
  if (basis === "current-effective") return ["submitted", "approved"];
  if (basis === "approved") return ["approved"];
  return [...participationStatuses];
}

/** A login or an unverified student number alone does not establish student identity. */
export function participationIdentityKey(fact: {
  role: string; trust: string; studentVerified: boolean;
  userId?: string | null; verifiedStudentKey?: string | null;
}) {
  if (fact.role === "advisor" || fact.trust !== "verified" || !fact.studentVerified) return null;
  if (fact.userId) return `user:${fact.userId}`;
  return fact.verifiedStudentKey ? `student:${fact.verifiedStudentKey}` : null;
}

/** The explicit student grant survives mixed roles; profile completeness is coverage. */
export function inParticipationCohort(profile: {
  kind: string; status: string; emailVerified: boolean; explicitStudentGrant: boolean;
}) {
  return profile.kind === "student" && profile.status === "active" && profile.emailVerified && profile.explicitStudentGrant;
}

export function participationRate(numerator: number, denominator: number) {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || numerator < 0 || denominator < numerator) {
    throw new Error("Participation numerator must be a subset of its population");
  }
  return denominator === 0 ? null : numerator / denominator;
}
