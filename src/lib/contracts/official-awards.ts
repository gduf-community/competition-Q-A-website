import { z } from "zod";

export const OFFICIAL_AWARD_LIMITS = {
  fileBytes: 5 * 1024 * 1024, bodyBytes: 5 * 1024 * 1024 + 64 * 1024,
  rows: 1000, cells: 32_000, expandedBytes: 20 * 1024 * 1024,
  archiveEntries: 512, parseMs: 2000, pageSize: 100, awardExport: 500, memberExport: 5000,
} as const;
export const awardUuid = z.uuid(); // registrationId is a UUID, never registration_no.
const shortText = (max: number) => z.string().max(max).refine(v => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v));
export const awardDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => {
  const date = new Date(`${v}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === v && Number(v.slice(0, 4)) >= 1950 && Number(v.slice(0, 4)) <= 2200;
});
export const awardLevelCode = z.enum(["special", "first", "second", "third", "excellence", "other", "unclassified"]);
export const awardRowStatus = z.enum(["pending", "suggested", "ambiguous", "unmatched", "ready", "confirmed", "ignored"]);
export const awardSourceKind = z.enum(["csv", "xlsx", "paste", "manual", "reference"]);
export const awardRowLayout = z.enum(["award_per_row", "member_per_row"]);
export const awardFields = ["official_name", "student_no", "recipients", "college", "major", "grade", "sub_track", "team_name", "group_key", "award_title_raw", "level_raw", "award_year", "award_date", "advisor_names", "external_award_no"] as const;
export const awardField = z.enum(awardFields);
export type AwardField = z.infer<typeof awardField>;
export const awardRecipientInput = z.strictObject({
  officialName: shortText(100).min(1).refine(v => Boolean(v.trim())), studentNo: shortText(64).optional(),
  college: shortText(120).nullable().optional(), major: shortText(120).nullable().optional(), grade: shortText(64).nullable().optional(),
});
export const awardDraftInput = z.strictObject({
  officialName: shortText(100).optional(), studentNo: shortText(64).optional(),
  college: shortText(120).nullable().optional(), major: shortText(120).nullable().optional(), grade: shortText(64).nullable().optional(),
  subTrack: shortText(120).nullable().optional(), teamName: shortText(255).nullable().optional(), groupKey: shortText(160).nullable().optional(),
  awardKind: z.enum(["individual", "team"]).nullable().optional(),
  awardTitleRaw: shortText(255).nullable().optional(), levelRaw: shortText(160).nullable().optional(),
  levelCode: awardLevelCode.optional(), awardYear: z.number().int().min(1950).max(2200).nullable().optional(), awardDate: awardDate.nullable().optional(),
  advisorNames: z.array(shortText(100).min(1)).max(20).optional(), externalAwardNo: shortText(128).nullable().optional(),
  recipients: z.array(awardRecipientInput).min(1).max(100).optional(),
});
export type AwardDraft = z.infer<typeof awardDraftInput>;
export const awardImportInput = z.strictObject({
  competitionId: awardUuid, sourceKind: awardSourceKind, sourceLabel: shortText(255).min(1).refine(v => Boolean(v.trim())), rowLayout: awardRowLayout,
  text: z.string().max(OFFICIAL_AWARD_LIMITS.fileBytes).optional(),
  rows: z.array(awardDraftInput).min(1).max(OFFICIAL_AWARD_LIMITS.rows).optional(),
  defaults: awardDraftInput.omit({ officialName: true, studentNo: true, recipients: true }).optional(),
  columnMapping: z.array(z.strictObject({ column: z.number().int().min(0).max(31), field: awardField })).max(32).optional(),
  conflictRules: z.partialRecord(awardField, z.enum(["column", "default"])).optional(),
  encoding: z.enum(["utf-8", "gb18030"]).default("utf-8"), delimiter: z.enum([",", "\t"]).optional(),
  sheet: shortText(100).optional(), headerRow: z.number().int().min(1).max(100).default(1), hasHeader: z.boolean().default(true),
}).superRefine((v, ctx) => {
  const bad = (message: string) => ctx.addIssue({ code: "custom", message });
  if (v.sourceKind === "manual" ? !v.rows || v.text !== undefined : v.rows !== undefined) bad("Invalid source payload");
  if (["paste", "reference"].includes(v.sourceKind) && !v.text?.trim()) bad("Transcription required");
  if (["csv", "xlsx"].includes(v.sourceKind) && v.text !== undefined) bad("File source required");
  const mappings = v.columnMapping ?? [];
  if (new Set(mappings.map(x => x.column)).size !== mappings.length || new Set(mappings.map(x => x.field)).size !== mappings.length) bad("Duplicate mapping");
});
export type AwardImportInput = z.infer<typeof awardImportInput>;
export const awardPageQuery = z.strictObject({ cursor: z.coerce.number().int().min(0).max(OFFICIAL_AWARD_LIMITS.fileBytes).default(0), limit: z.coerce.number().int().min(1).max(100).default(50) });
export const awardListQuery = z.strictObject({
  cursor: awardUuid.optional(), limit: z.coerce.number().int().min(1).max(100).default(50),
  awardYear: z.coerce.number().int().min(1950).max(2200).optional(), levelCode: awardLevelCode.optional(),
  subTrack: shortText(120).optional(), q: shortText(100).optional(), sort: z.enum(["confirmedAt", "awardYear"]).default("confirmedAt"),
});
export const awardExportQuery = awardListQuery.omit({ cursor: true, limit: true }).extend({ format: z.enum(["csv", "xlsx"]), view: z.enum(["award", "member"]) });
/** Literal LIKE/ILIKE input; consumers still bind this value and use a fixed server-owned column. */
export function escapeOfficialAwardLike(value: string) { return shortText(100).parse(value).replace(/[%_\\]/g, "\\$&"); }
export const awardCandidateInput = z.strictObject({ registrationId: awardUuid, revisionNo: z.number().int().positive(), memberKind: z.enum(["applicant", "team_member"]), memberPosition: z.number().int().min(0).max(100) });
export const awardRowPatchInput = z.strictObject({
  expectedVersion: z.number().int().positive(), decision: z.enum(["choose_candidate", "manual", "clear", "ignore"]),
  candidate: awardCandidateInput.optional(), fields: awardDraftInput.optional(), note: shortText(1000).min(1),
}).refine(v => (v.decision === "choose_candidate") === Boolean(v.candidate));
// Client creates a new member or updates an existing member explicitly; identity and provenance are server-owned.
export const awardMemberChangeInput = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("create"), fields: awardRecipientInput }),
  z.strictObject({ operation: z.literal("update"), memberId: awardUuid, fields: awardRecipientInput.partial() }),
]);
export const awardPatchInput = z.strictObject({ expectedVersion: z.number().int().positive(), reason: shortText(1000).min(1), fields: awardDraftInput.omit({ recipients: true, officialName: true, studentNo: true }), members: z.array(awardMemberChangeInput).max(100).optional() });
export const awardVoidInput = z.strictObject({ expectedVersion: z.number().int().positive(), reason: shortText(1000).min(1) });
export const awardCommitInput = z.strictObject({ expectedBatchVersion: z.number().int().positive(), selectedRowIds: z.array(awardUuid).min(1).max(1000), grouping: z.array(z.strictObject({ kind: z.enum(["individual", "team"]), rowIds: z.array(awardUuid).min(1).max(1000), levelRaw: shortText(160).nullable() })).max(1000) });
export const awardSummaryQuery = awardListQuery.extend({ dimension: z.enum(["college", "major", "grade", "person", "year"]) });
export const awardDraftPreview = awardDraftInput.omit({ studentNo: true, recipients: true }).extend({
  studentNoMasked: shortText(64).optional(),
  recipients: z.array(awardRecipientInput.omit({ studentNo: true }).extend({ studentNoMasked: shortText(64).optional() })).min(1).max(100).optional(),
});
export const awardRowPreview = z.strictObject({ rowId: awardUuid, rowNo: z.number().int().positive(), version: z.number().int().positive(), rowStatus: awardRowStatus, groupKey: z.string().nullable(), fields: awardDraftPreview, errors: z.array(z.string()), warnings: z.array(z.string()) });
export const awardBatchPreview = z.strictObject({ batchId: awardUuid, competitionId: awardUuid, version: z.number().int().positive(), sourceKind: awardSourceKind, sourceLabel: z.string(), rowLayout: awardRowLayout, status: z.enum(["draft", "partially_confirmed", "confirmed", "voided"]), counts: z.record(z.string(), z.number().int().min(0)), rows: z.array(awardRowPreview), nextCursor: z.number().int().nullable(), duplicateBatchIds: z.array(awardUuid) });
export const officialAwardMemberDto = awardRecipientInput.omit({ studentNo: true }).extend({
  memberId: awardUuid, personId: awardUuid.nullable(), displayName: shortText(100), studentNoMasked: shortText(64).nullable(),
  identityState: z.enum(["verified", "unverified"]), snapshotSource: z.enum(["official", "registration", "manual", "unknown"]),
  sourceRegistrationId: awardUuid.nullable(), sourceRevisionNo: z.number().int().positive().nullable(),
});
export const officialAwardDto = awardDraftInput.omit({ studentNo: true, officialName: true, recipients: true }).extend({
  awardId: awardUuid, competitionId: awardUuid, originBatchId: awardUuid, version: z.number().int().positive(),
  awardKind: z.enum(["individual", "team"]), status: z.enum(["confirmed", "voided"]),
  members: z.array(officialAwardMemberDto).max(100),
  advisors: z.array(z.strictObject({ advisorId: awardUuid, officialName: shortText(100).nullable(), displayName: shortText(100), snapshotSource: z.enum(["official", "registration", "manual"]), sourceRegistrationId: awardUuid.nullable(), sourceRevisionNo: z.number().int().positive().nullable() })).max(20),
});
export const awardErrorResponse = z.strictObject({ code: z.string(), message: z.string() });
export class OfficialAwardError extends Error {
  constructor(readonly code: string, readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 503, message: string) { super(message); }
}
export const OFFICIAL_AWARD_HTTP = [
  ["POST", "/api/admin/official-awards/imports"], ["GET", "/api/admin/official-awards/imports/{batchId}"],
  ["GET", "/api/admin/official-awards/imports/{batchId}/rows/{rowId}/candidates"], ["PATCH", "/api/admin/official-awards/imports/{batchId}/rows/{rowId}"], ["POST", "/api/admin/official-awards/imports/{batchId}/commit"],
  ["GET", "/api/admin/official-awards/competitions/{competitionId}"], ["GET", "/api/admin/official-awards/competitions/{competitionId}/export"],
  ["PATCH", "/api/admin/official-awards/{awardId}"], ["POST", "/api/admin/official-awards/{awardId}/void"],
  ["GET", "/api/admin/official-awards/summary"], ["GET", "/api/admin/official-awards/summary/export"], ["GET", "/api/admin/official-awards/persons/{personId}"],
  ["GET", "/api/me/official-awards"], ["GET", "/api/me/official-awards/export"],
] as const;
