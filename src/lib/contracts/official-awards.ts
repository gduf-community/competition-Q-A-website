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
  school: shortText(200).nullable().optional(), college: shortText(120).nullable().optional(), major: shortText(120).nullable().optional(), grade: shortText(64).nullable().optional(),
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
  cursor: z.string().min(1).max(2048).optional(), limit: z.coerce.number().int().min(1).max(100).default(50),
  year: z.coerce.number().int().min(1950).max(2200).optional(), level: awardLevelCode.optional(),
  awardYear: z.coerce.number().int().min(1950).max(2200).optional(), levelCode: awardLevelCode.optional(),
  subTrack: shortText(120).optional(), q: shortText(100).optional(), sort: z.enum(["confirmedAt", "awardYear"]).default("confirmedAt"),
});
export const awardExportQuery = awardListQuery.omit({ cursor: true, limit: true }).extend({ format: z.enum(["csv", "xlsx"]), view: z.enum(["award", "member"]) });
/** Literal LIKE/ILIKE input; consumers still bind this value and use a fixed server-owned column. */
export function escapeOfficialAwardLike(value: string) { return shortText(100).parse(value).replace(/[%_\\]/g, "\\$&"); }
const awardReason = shortText(1000).min(1).refine(v => Boolean(v.trim()));
export const awardCandidateInput = z.strictObject({ registrationId: awardUuid, revisionNo: z.number().int().positive(), memberKind: z.enum(["applicant", "team_member"]), memberPosition: z.number().int().min(0).max(100), historical: z.boolean().default(false), historyReason: awardReason.optional() }).refine(v => !v.historical || Boolean(v.historyReason));
export const awardCandidateQuery = z.strictObject({ recipientIndex: z.coerce.number().int().min(0).max(99).default(0), registrationId: awardUuid.optional(), revisionNo: z.coerce.number().int().positive().optional(), historyReason: awardReason.optional() }).refine(v => (!v.revisionNo && !v.historyReason) || Boolean(v.registrationId && v.revisionNo && v.historyReason));
export const awardIdentityVerification = z.strictObject({ method: z.enum(["account", "student_no"]), schoolCode: shortText(80).min(1).refine(v => Boolean(v.trim())).optional(), reason: awardReason }).refine(v => v.method !== "student_no" || Boolean(v.schoolCode?.trim()));
const sourceRecipientIndex = z.number().int().min(0).max(99).nullable().optional();
const sourceAdvisorIndex = z.number().int().min(0).max(19).nullable().optional();
export const awardRecipientDecision = z.strictObject({ recipientIndex: z.number().int().min(0).max(99), sourceRecipientIndex, decision: z.enum(["choose_candidate", "manual"]), candidate: awardCandidateInput.optional(), verification: awardIdentityVerification.optional() }).refine(v => (v.decision === "choose_candidate") === Boolean(v.candidate));
export const awardAdvisorDecision = z.discriminatedUnion("decision", [
  z.strictObject({ decision: z.literal("manual"), sourceAdvisorIndex, displayName: shortText(100).min(1).refine(v => Boolean(v.trim())), college: shortText(120).nullable().optional(), major: shortText(120).nullable().optional() }),
  z.strictObject({ decision: z.literal("choose_candidate"), sourceAdvisorIndex, candidate: awardCandidateInput }),
]);
export const awardRowPatchInput = z.strictObject({
  expectedVersion: z.number().int().positive(), decision: z.enum(["choose_candidate", "manual", "resolve", "clear", "ignore"]),
  candidate: awardCandidateInput.optional(), sourceRecipientIndex, fields: awardDraftInput.optional(), note: awardReason,
  recipients: z.array(awardRecipientDecision).min(1).max(100).optional(), advisors: z.array(awardAdvisorDecision).max(20).optional(),
}).refine(v => (v.decision === "choose_candidate") === Boolean(v.candidate)).refine(v => v.decision === "resolve" ? Boolean(v.recipients) : !v.recipients).refine(v => v.sourceRecipientIndex === undefined || ["manual", "choose_candidate"].includes(v.decision));
// Client creates a new member or updates an existing member explicitly; identity and provenance are server-owned.
export const awardMemberChangeInput = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("create"), fields: awardRecipientInput }),
  z.strictObject({ operation: z.literal("update"), memberId: awardUuid, fields: awardRecipientInput.omit({ officialName: true }).partial().extend({ displayName: shortText(100).min(1).refine(v => Boolean(v.trim())).optional() }) }),
  z.strictObject({ operation: z.literal("remove"), memberId: awardUuid }),
]);
export const awardPatchInput = z.strictObject({ expectedVersion: z.number().int().positive(), reason: awardReason, fields: awardDraftInput.pick({ awardKind: true, teamName: true, subTrack: true, awardYear: true, awardDate: true, levelCode: true, externalAwardNo: true }), members: z.array(awardMemberChangeInput).max(100).optional(), advisors: z.array(awardAdvisorDecision.options[0].omit({ sourceAdvisorIndex: true }).extend({ advisorId: awardUuid.optional() })).max(20).optional() });
export const awardVoidInput = z.strictObject({ expectedVersion: z.number().int().positive(), reason: awardReason });
export const awardCommitInput = z.strictObject({ expectedBatchVersion: z.number().int().positive(), selectedRowIds: z.array(awardUuid).min(1).max(1000), grouping: z.array(z.strictObject({ kind: z.enum(["individual", "team"]), rowIds: z.array(awardUuid).min(1).max(1000), levelRaw: shortText(160).nullable() })).max(1000), independentReason: awardReason.optional() }).refine(v => new Set(v.selectedRowIds).size === v.selectedRowIds.length);
export const awardCommitResult = z.strictObject({ createdAwardIds: z.array(awardUuid), skippedRows: z.array(awardUuid), batchVersion: z.number().int().positive(), remainingUnresolved: z.number().int().nonnegative() });
export const awardRowPatchResult = z.strictObject({ rowId: awardUuid, version: z.number().int().positive(), rowStatus: awardRowStatus, batchVersion: z.number().int().positive() });
export const awardChangeResult = z.strictObject({ awardId: awardUuid, version: z.number().int().positive(), status: z.enum(["confirmed", "voided"]) });
const awardPointerDto = z.strictObject({ registrationId: awardUuid, revisionNo: z.number().int().positive(), memberKind: z.enum(["applicant", "team_member"]), memberPosition: z.number().int().nonnegative(), historical: z.boolean() });
const awardRecipientPreview = awardRecipientInput.omit({ studentNo: true }).extend({ studentNoMasked: shortText(64).optional() });
export const awardCandidatesResult = z.strictObject({
  rowId: awardUuid, rowVersion: z.number().int().positive(), batchVersion: z.number().int().positive(), recipientIndex: z.number().int().nonnegative(),
  sourceRecipientIndex: z.number().int().min(0).max(99).nullable(),
  rowStatus: z.enum(["suggested", "ambiguous", "unmatched", "conflict"]), official: awardRecipientPreview.nullable(), corrected: awardRecipientPreview,
  selectedCandidate: awardPointerDto.nullable(), verificationMethod: z.enum(["account", "student_no"]).nullable(),
  candidates: z.array(awardPointerDto.extend({ name: shortText(100), subTrack: z.string().nullable(), school: shortText(200).nullable(), college: shortText(120).nullable(), major: shortText(120).nullable(), grade: shortText(64).nullable(), conflicts: z.array(z.string()), studentNoMasked: shortText(64).nullable() })).max(100),
  advisorCandidates: z.array(z.strictObject({ registrationId: awardUuid, revisionNo: z.number().int().positive(), memberPosition: z.number().int().nonnegative(), name: shortText(100), college: shortText(120).nullable(), major: shortText(120).nullable() })).max(20),
  advisorSelections: z.array(z.union([awardAdvisorDecision.options[0], z.strictObject({ decision: z.literal("choose_candidate"), sourceAdvisorIndex, candidate: awardPointerDto })])).max(20),
});
const awardReportFilters = z.strictObject({
  competitionId: awardUuid.optional(), awardYear: z.coerce.number().int().min(1950).max(2200).optional(),
  levelCode: awardLevelCode.optional(), subTrack: shortText(120).optional(), q: shortText(100).optional(),
  college: shortText(120).optional(), major: shortText(120).optional(), grade: shortText(64).optional(),
});
const awardReportPage = { page: z.coerce.number().int().min(1).max(100000).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50) };
export const awardSummaryQuery = awardReportFilters.extend({ dimension: z.enum(["college", "major", "grade", "person", "year"]), ...awardReportPage });
export const awardPersonQuery = awardReportFilters.extend(awardReportPage);
const awardReportDownload = { format: z.enum(["csv", "xlsx"]), expectedVersion: z.string().regex(/^[a-f0-9]{32}$/).optional() };
export const awardSummaryExportQuery = awardSummaryQuery.omit({ page: true, pageSize: true }).extend(awardReportDownload);
export const awardPersonalExportQuery = awardReportFilters.extend(awardReportDownload);
export const awardReportCounts = z.strictObject({ awardCount: z.number().int().nonnegative(), memberCount: z.number().int().nonnegative(), verifiedPersonCount: z.number().int().nonnegative(), unverifiedMemberCount: z.number().int().nonnegative() });
export const awardSummaryResult = z.strictObject({
  dimension: awardSummaryQuery.shape.dimension, totals: awardReportCounts, total: z.number().int().nonnegative(),
  page: z.number().int().positive(), pageSize: z.number().int().positive(), datasetVersion: z.string(),
  items: z.array(awardReportCounts.extend({ key: z.array(z.string().nullable()), label: z.string() })),
});
export const awardPersonResult = z.strictObject({
  personId: awardUuid.nullable(), totals: awardReportCounts, total: z.number().int().nonnegative(),
  page: z.number().int().positive(), pageSize: z.number().int().positive(), datasetVersion: z.string(),
  items: z.array(z.strictObject({ awardId: awardUuid, competitionId: awardUuid, competitionTitle: z.string(), version: z.number().int().positive(),
    awardYear: z.number().int().nullable(), awardDate: z.string().nullable(), subTrack: z.string().nullable(), awardKind: z.enum(["individual", "team"]), teamName: z.string().nullable(), awardTitle: z.string().nullable(), levelCode: awardLevelCode,
    memberId: awardUuid, displayName: z.string(), college: z.string().nullable(), major: z.string().nullable(), grade: z.string().nullable(),
  })),
});
export const awardDraftPreview = awardDraftInput.omit({ studentNo: true, recipients: true }).extend({
  studentNoMasked: shortText(64).optional(),
  recipients: z.array(awardRecipientInput.omit({ studentNo: true }).extend({ studentNoMasked: shortText(64).optional() })).min(1).max(100).optional(),
});
const awardMappedRow = z.strictObject({ rowNo: z.number().int().positive(), fields: awardDraftPreview, errors: z.array(z.string()), warnings: z.array(z.string()) });
export const awardSourcePreview = z.strictObject({
  sheets: z.array(z.string()), sheet: z.string().nullable(), columns: z.array(z.string()),
  columnMapping: awardImportInput.shape.columnMapping.unwrap(), total: z.number().int().nonnegative(),
  rows: z.array(awardMappedRow).max(OFFICIAL_AWARD_LIMITS.pageSize), nextCursor: z.number().int().nullable(), duplicateBatchIds: z.array(awardUuid),
});
export const awardRowPreview = awardMappedRow.extend({
  rowId: awardUuid, version: z.number().int().positive(), rowStatus: awardRowStatus, groupKey: z.string().nullable(),
  originalFields: awardDraftPreview, advisorSelections: awardCandidatesResult.shape.advisorSelections,
  matchStatuses: z.array(awardCandidatesResult.shape.rowStatus).max(100).optional(),
  recipientSelections: z.array(z.strictObject({
    recipientIndex: awardCandidatesResult.shape.recipientIndex, sourceRecipientIndex: awardCandidatesResult.shape.sourceRecipientIndex,
    selectedCandidate: awardCandidatesResult.shape.selectedCandidate, verificationMethod: awardCandidatesResult.shape.verificationMethod,
  })).max(100),
});
export const awardBatchPreview = z.strictObject({ batchId: awardUuid, competitionId: awardUuid, version: z.number().int().positive(), sourceKind: awardSourceKind, sourceLabel: z.string(), rowLayout: awardRowLayout, status: z.enum(["draft", "partially_confirmed", "confirmed", "voided"]), counts: z.record(z.string(), z.number().int().min(0)), rows: z.array(awardRowPreview), nextCursor: z.number().int().nullable(), duplicateBatchIds: z.array(awardUuid) });
export const officialAwardMemberDto = awardRecipientInput.omit({ studentNo: true }).extend({
  memberId: awardUuid, personId: awardUuid.nullable(), displayName: shortText(100), studentNoMasked: shortText(64).nullable(),
  identityState: z.enum(["verified", "unverified"]), snapshotSource: z.enum(["official", "registration", "manual", "unknown"]),
  sourceRegistrationId: awardUuid.nullable(), sourceRevisionNo: z.number().int().positive().nullable(),
  snapshotSources: z.record(z.enum(["school", "college", "major", "grade"]), z.enum(["official", "registration", "manual", "unknown"])),
  sourceMemberKind: z.enum(["applicant", "team_member"]).nullable(), sourceMemberPosition: z.number().int().nonnegative().nullable(),
});
export const officialAwardDto = awardDraftInput.omit({ studentNo: true, officialName: true, recipients: true }).extend({
  awardId: awardUuid, competitionId: awardUuid, originBatchId: awardUuid, version: z.number().int().positive(),
  confirmedAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
  awardKind: z.enum(["individual", "team"]), status: z.enum(["confirmed", "voided"]),
  members: z.array(officialAwardMemberDto).max(100),
  advisors: z.array(z.strictObject({ advisorId: awardUuid, officialName: shortText(100).nullable(), displayName: shortText(100), college: shortText(120).nullable(), major: shortText(120).nullable(), snapshotSource: z.enum(["official", "registration", "manual"]), sourceRegistrationId: awardUuid.nullable(), sourceRevisionNo: z.number().int().positive().nullable() })).max(20),
});
export const officialAwardListDto = z.strictObject({
  competitionId: awardUuid, items: z.array(officialAwardDto).max(100), rowCount: z.number().int().nonnegative(),
  permissions: z.strictObject({ canExport: z.boolean(), canCorrect: z.boolean(), canVoid: z.boolean() }),
  summary: z.strictObject({ awardCount: z.number().int().nonnegative(), memberCount: z.number().int().nonnegative(), verifiedPersonCount: z.number().int().nonnegative(), unverifiedMemberCount: z.number().int().nonnegative() }),
  hasMore: z.boolean(), nextCursor: z.string().nullable(),
});
export const awardErrorResponse = z.strictObject({ code: z.string(), message: z.string() });
export class OfficialAwardError extends Error {
  constructor(readonly code: string, readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 503, message: string) { super(message); }
}
export const OFFICIAL_AWARD_HTTP = [
  ["GET", "/api/admin/official-awards/competitions"], ["POST", "/api/admin/official-awards/imports/preview"],
  ["POST", "/api/admin/official-awards/imports"], ["GET", "/api/admin/official-awards/imports/{batchId}"],
  ["GET", "/api/admin/official-awards/imports/{batchId}/rows/{rowId}/candidates"], ["PATCH", "/api/admin/official-awards/imports/{batchId}/rows/{rowId}"], ["POST", "/api/admin/official-awards/imports/{batchId}/commit"],
  ["GET", "/api/admin/official-awards/competitions/{competitionId}"], ["GET", "/api/admin/official-awards/competitions/{competitionId}/export"],
  ["PATCH", "/api/admin/official-awards/{awardId}"], ["POST", "/api/admin/official-awards/{awardId}/void"],
  ["GET", "/api/admin/official-awards/summary"], ["GET", "/api/admin/official-awards/summary/export"], ["GET", "/api/admin/official-awards/persons/{personId}"],
  ["GET", "/api/me/official-awards"], ["GET", "/api/me/official-awards/export"],
] as const;
