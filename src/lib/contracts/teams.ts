import { z } from "zod";
import { applicationAdvisorSchema, MAX_APPLICATION_ADVISORS, teamSubTrackSchema } from "./applications";

export const TEAM_STATUSES = ["recruiting", "closed", "frozen", "dissolved"] as const;
export const TEAM_APPLICATION_STATUSES = ["pending_leader_review", "rejected_by_leader", "pending_admin_review", "rejected_by_admin", "approved", "cancelled", "expired"] as const;
export type TeamStatus = typeof TEAM_STATUSES[number];
export type TeamApplicationStatus = typeof TEAM_APPLICATION_STATUSES[number];
export interface TeamSummary {
  id: string; competitionId: string; competitionTitle: string; selectedSubTrack: string | null;
  name: string; description: string; recruitmentText: string; capacity: number; memberCount: number;
  status: TeamStatus; version: number; createdAt: string;
}
export interface TeamApplication {
  id: string; teamId: string; teamName: string; competitionId: string; competitionTitle: string;
  applicantName: string; status: TeamApplicationStatus; message: string; version: number; createdAt: string; updatedAt: string;
}
export interface TeamLog {
  id: string; applicationId: string | null; action: string; fromStatus: string | null;
  toStatus: string | null; reason: string | null; actorName: string; createdAt: string;
}
const fields = {
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(2000),
  recruitmentText: z.string().trim().max(2000),
  capacity: z.number().int().min(2).max(100),
};
export const teamRegistrationDraftSchema = z.object({
  statement: z.string().trim().max(10000),
  advisors: z.array(applicationAdvisorSchema.strict()).max(MAX_APPLICATION_ADVISORS),
}).strict();
export const createTeamSchema = z.object({
  competitionId: z.uuid().transform(value => value.toLowerCase()), selectedSubTrack: teamSubTrackSchema.nullable().optional(), ...fields,
  registrationDraft: teamRegistrationDraftSchema.optional(),
}).strict();
export const teamVersionSchema = z.object({ expectedVersion: z.number().int().positive() }).strict();
export const updateTeamSchema = z.object({
  ...fields, expectedVersion: z.number().int().positive(), status: z.enum(["recruiting", "closed"]).optional(),
}).strict();
export const joinTeamSchema = z.object({
  expectedVersion: z.number().int().positive(), message: z.string().trim().max(2000),
}).strict();
export const teamReviewSchema = z.object({
  expectedVersion: z.number().int().positive(), action: z.enum(["approve", "reject"]),
  reason: z.string().trim().max(1000).optional(),
}).strict().refine(value => value.action !== "reject" || Boolean(value.reason), { message: "驳回时必须填写原因。", path: ["reason"] });
export type CreateTeamInput = z.infer<typeof createTeamSchema>;
export type TeamReviewInput = z.infer<typeof teamReviewSchema>;
export type TeamCommandResult = { teamId: string; teamVersion: number; applicationId?: string; status?: TeamApplicationStatus; version?: number; membershipId?: string };
