import { z } from "zod";
import { awardCandidateInput, awardDraftInput, awardRecipientInput, OfficialAwardError } from "@/lib/contracts/official-awards";
import { maskStudentNo, resolveSnapshotStudentNo } from "@/lib/security/personal-data";

export type AwardPointer = z.infer<typeof awardCandidateInput>;
export type AwardRecipient = z.infer<typeof awardRecipientInput>;
export type AwardFields = z.infer<typeof awardDraftInput>;
export function redactedAwardFields(fields: AwardFields) {
  const { studentNo, recipients, ...rest } = fields;
  return { ...rest, ...(studentNo ? { studentNoMasked: maskStudentNo(studentNo) } : {}),
    ...(recipients ? { recipients: recipients.map(({ studentNo, ...member }) => ({ ...member, ...(studentNo ? { studentNoMasked: maskStudentNo(studentNo) } : {}) })) } : {}) };
}
export type AwardStudentCandidate = AwardPointer & {
  name: string; studentNo: string | null; school: string | null; college: string | null;
  major: string | null; grade: string | null; accountUserId: string | null; subTrack: string | null;
};
export const normalizeAwardMatch = (value: string) => value.normalize("NFKC").trim().replace(/\s+/g, " ");
const text = (value: unknown) => typeof value === "string" && value.trim() ? value : null;

function studentNumber(snapshot: Record<string, unknown>) {
  const value = resolveSnapshotStudentNo(snapshot);
  if (snapshot.studentNoCiphertext && !value) throw new OfficialAwardError("REGISTRATION_KEY_UNAVAILABLE", 503, "报名快照解密暂不可用。");
  return value ?? (typeof snapshot.studentNo === "string" && !/shadow-|\*/.test(snapshot.studentNo) ? snapshot.studentNo : null);
}

/** Positions belong to the immutable revision arrays, never today's team_member IDs. */
export function awardRevisionCandidates(registration: { id: string; applicantUserId: string }, revision: {
  revisionNo: number; applicantSnapshotJson: Record<string, unknown>;
  teamSnapshotJson: Record<string, unknown>[]; payloadSnapshotJson: Record<string, unknown>;
}) {
  const applicant = revision.applicantSnapshotJson;
  const candidate = (snapshot: Record<string, unknown>, memberKind: "applicant" | "team_member", memberPosition: number): AwardStudentCandidate => ({
    registrationId: registration.id, revisionNo: revision.revisionNo, memberKind, memberPosition, historical: false,
    name: text(snapshot.name) ?? "", studentNo: studentNumber(snapshot), school: text(snapshot.school), subTrack: text(revision.payloadSnapshotJson.selectedSubTrack),
    college: text(snapshot.college), major: text(snapshot.major), grade: text(snapshot.grade),
    accountUserId: memberKind === "applicant" && applicant.userId === registration.applicantUserId ? registration.applicantUserId : null,
  });
  const students: AwardStudentCandidate[] = applicant.name ? [candidate(applicant, "applicant", 0)] : [];
  for (const [position, member] of revision.teamSnapshotJson.entries()) {
    if (member.memberRole === "advisor" || member.member_role === "advisor") continue;
    const next = candidate(member, "team_member", position);
    if (!next.name) continue;
    if (applicant.userId === registration.applicantUserId && member.userId === registration.applicantUserId) continue;
    if (students[0]?.memberKind === "applicant" && next.studentNo && students[0].studentNo &&
        normalizeAwardMatch(next.studentNo) === normalizeAwardMatch(students[0].studentNo) && normalizeAwardMatch(next.name) === normalizeAwardMatch(students[0].name)) continue;
    students.push(next);
  }
  const rawAdvisors = revision.payloadSnapshotJson.advisors;
  const advisors = (Array.isArray(rawAdvisors) ? rawAdvisors : []).map((advisor, position) => {
    const value = advisor as Record<string, unknown>;
    return { memberPosition: position, name: text(value.name) ?? "", college: text(value.college), major: text(value.major) };
  }).filter(v => v.name);
  return { students, advisors };
}

export function awardRecipients(fields: AwardFields): AwardRecipient[] {
  return fields.recipients ?? (fields.officialName?.trim() ? [{ officialName: fields.officialName, studentNo: fields.studentNo, college: fields.college, major: fields.major, grade: fields.grade }] : []);
}

export function awardCandidateConflicts(recipient: AwardRecipient, candidate: AwardStudentCandidate) {
  const conflicts: string[] = [];
  if (normalizeAwardMatch(recipient.officialName) !== normalizeAwardMatch(candidate.name)) conflicts.push("NAME_CONFLICT");
  if (recipient.studentNo && (!candidate.studentNo || normalizeAwardMatch(recipient.studentNo) !== normalizeAwardMatch(candidate.studentNo))) conflicts.push("STUDENT_NO_CONFLICT");
  if (recipient.school && candidate.school && normalizeAwardMatch(recipient.school) !== normalizeAwardMatch(candidate.school)) conflicts.push("SCHOOL_CONFLICT");
  return conflicts;
}

export function awardSnapshot(recipient: AwardRecipient, original: AwardRecipient | undefined, candidate?: AwardStudentCandidate) {
  const sources: Record<string, "official" | "registration" | "manual" | "unknown"> = {};
  const values: Record<string, string | null> = {};
  for (const key of ["school", "college", "major", "grade"] as const) {
    if (recipient[key] !== undefined) {
      values[key] = recipient[key]?.trim() ? recipient[key]! : null;
      sources[key] = values[key] === null ? "unknown" : original?.[key] === recipient[key] ? "official" : "manual";
    } else {
      values[key] = candidate?.[key] ?? null;
      sources[key] = values[key] ? "registration" : "unknown";
    }
  }
  const known = Object.values(sources).filter(source => source !== "unknown");
  const snapshotSource = known.includes("manual") ? "manual" : known.includes("official") ? "official" : known.includes("registration") ? "registration" : "unknown";
  return { schoolSnapshot: values.school, collegeSnapshot: values.college, majorSnapshot: values.major, gradeSnapshot: values.grade, snapshotSourcesJson: sources, snapshotSource };
}

/** Every selected row appears exactly once; a member layout cannot commit half a group. */
export function validateAwardGroups(selected: string[], groups: { kind: "individual" | "team"; rowIds: string[] }[], rows: { id: string; groupKey: string | null }[], layout: string) {
  const flattened = groups.flatMap(g => g.rowIds);
  if (!groups.length || flattened.length !== selected.length || new Set(flattened).size !== flattened.length || flattened.some(id => !selected.includes(id))) throw new OfficialAwardError("INVALID_GROUPING", 422, "每个选中行必须且只能属于一个奖项组。");
  for (const group of groups) {
    const selectedRows = rows.filter(row => group.rowIds.includes(row.id));
    if (selectedRows.length !== group.rowIds.length) throw new OfficialAwardError("ROW_SCOPE_DENIED", 403, "分组包含其他批次的行。");
    if (layout === "award_per_row" && selectedRows.length !== 1) throw new OfficialAwardError("INVALID_GROUPING", 422, "一行一奖布局不能跨行合奖。");
    if (layout === "member_per_row") {
      const key = selectedRows[0]?.groupKey;
      if (!key?.trim() || selectedRows.some(row => row.groupKey !== key) || rows.some(row => row.groupKey === key && !group.rowIds.includes(row.id))) throw new OfficialAwardError("INCOMPLETE_GROUP", 422, "请明确组号并一次确认该组的全部有效行。");
    }
  }
}
