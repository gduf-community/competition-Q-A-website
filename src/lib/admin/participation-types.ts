/** Frozen by API #150. Legacy AdminAnalyticsPayload remains a separate v0 contract. */
export const participationMetricVersion = "competition-participation-v1" as const;
export type ParticipationBasis = "current-effective" | "ever-submitted" | "approved" | "record";
export type ParticipationDataStatus = "complete" | "partial" | "unavailable" | "notApplicable";
export interface ParticipationCounts {
  recordCount: number;
  teamRegistrationRecordCount: number;
  teamCount: number | null;
  participantCount: number;
  platformParticipantCount: number;
  approvedParticipantCount: number;
  unresolvedMemberRecordCount: number;
}
export interface ParticipationMetadata {
  metricVersion: typeof participationMetricVersion;
  asOf: string;
  dataThrough: string | null;
  timezone: "Asia/Shanghai";
  countingBasis: ParticipationBasis;
  statusScope: import("@/lib/types").ApplicationStatus[];
  snapshotToken: string;
  populationAsOf: string;
  populationBasis: "current-profile";
  cohort: "active-verified-explicit-student-v1";
  coverage: { identity: ParticipationDataStatus; history: ParticipationDataStatus; demographics: ParticipationDataStatus };
  dataStatus: ParticipationDataStatus;
}
export interface ParticipationCompetition {
  competitionId: string;
  title: string;
  category: string;
  competitionYear: number;
  competitionStatus: string;
  registrationMode: "individual" | "team";
  registrationStartAt: string | null;
  registrationEndAt: string | null;
  entryPublishedAt: string | null;
  episodeId: string | null;
  windowVersion: number | null;
  counts: ParticipationCounts;
  teamCoverage: "complete" | "partial" | "notApplicable";
  platformParticipationRate: number | null;
  populationCount: number;
  rateNumerator: number;
}
export interface ParticipationList extends ParticipationMetadata {
  competitions: ParticipationCompetition[];
  total: number;
  page: number;
  pageSize: number;
}
export interface ParticipationOverview extends ParticipationMetadata {
  competition: ParticipationCompetition;
  capabilities: { canReadParticipants: boolean; canExportParticipants: boolean };
}
