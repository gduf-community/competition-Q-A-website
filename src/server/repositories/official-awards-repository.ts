import { createHash, randomUUID } from "node:crypto";
import { and, asc, count, countDistinct, desc, eq, exists, getTableColumns, ilike, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { getDb, type Database } from "@/lib/db/client";
import { officialAwardImportBatches as batches, officialAwardImportRows as rows, officialAwards as awards, officialAwardMembers as members, officialAwardAdvisors as advisors, officialAwardPersons as persons, officialAwardAuditLogs as audits, registrations, registrationRevisions, users, roleAssignments, eventLogs, competitions } from "@/lib/db/schema";
import type { SessionUser } from "@/lib/auth/session";
import { awardCandidateQuery, awardCandidatesResult, awardCommitInput, awardDraftInput, awardPatchInput, awardRowPatchInput, awardVoidInput, awardUuid, awardListQuery, awardExportQuery, escapeOfficialAwardLike, officialAwardListDto, OFFICIAL_AWARD_LIMITS, OfficialAwardError } from "@/lib/contracts/official-awards";
import { decryptAwardSource, encryptAwardSource, awardStudentNoHmac } from "@/lib/security/official-awards";
import { hashStudentNoLookup, maskStudentNo } from "@/lib/security/personal-data";
import { assertCanManageOfficialAwards, assertOfficialAwardWritesEnabled, officialAwardWritesEnabled } from "@/server/permissions/official-awards-permissions";
import { awardCandidateConflicts, awardRecipients, awardRevisionCandidates, awardSnapshot, normalizeAwardMatch, validateAwardGroups, redactedAwardFields, type AwardFields, type AwardPointer, type AwardStudentCandidate } from "@/lib/server/official-awards-resolution";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Row = typeof rows.$inferSelect;
type Patch = z.infer<typeof awardRowPatchInput>;
type Resolution = { fields: AwardFields; recipients: NonNullable<Patch["recipients"]>; advisors?: Patch["advisors"] };
type Parsed = { fields: AwardFields; errors: string[]; warnings: string[]; fieldsCiphertext?: string; resolutionCiphertext?: string };
type Member = typeof members.$inferInsert;
type Advisor = typeof advisors.$inferInsert;
type PreparedAdvisor = Advisor & { sourcePosition?: number };
type Identity = { userId: string | null; schoolCode: string | null; studentNoHmac: string | null; studentNo: string | null; name: string; method: "account" | "student_no"; reason: string };

function fail(code: string, status: 403 | 404 | 409 | 422, message: string): never { throw new OfficialAwardError(code, status, message); }
export const effectiveOfficialAward = eq(awards.status, "confirmed");
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
const pointerDto = (value: AwardPointer) => ({ registrationId: value.registrationId, revisionNo: value.revisionNo, memberKind: value.memberKind, memberPosition: value.memberPosition, historical: value.historical });

/** Hold current user/grant rows until COMMIT; JWT roles and browser identity never participate. */
export async function authorizeAwardActor(tx: Tx, actor: SessionUser, competitionId: string) {
  assertCanManageOfficialAwards(actor, competitionId);
  const [user] = await tx.select({ status: users.status }).from(users).where(eq(users.id, actor.id!)).for("share");
  const grants = await tx.select().from(roleAssignments).where(eq(roleAssignments.userId, actor.id!)).orderBy(asc(roleAssignments.id)).for("share");
  if (user?.status !== "active") fail("AWARD_SCOPE_DENIED", 403, "账号不可用。");
  const current = { ...actor, registrationGrants: grants };
  assertCanManageOfficialAwards(current, competitionId);
  return current;
}
async function transaction<T>(work: (tx: Tx) => Promise<T>, isolationLevel: "read committed" | "repeatable read" = "read committed"): Promise<T> {
  try {
    return await getDb().transaction(async tx => {
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
      return work(tx);
    }, { isolationLevel });
  } catch (error) {
    const code = (error as { code?: string; cause?: { code?: string } }).cause?.code ?? (error as { code?: string }).code;
    if (["23505", "40001", "40P01", "55P03"].includes(code ?? "")) throw new OfficialAwardError("AWARD_CONFLICT", 409, "数据已改变或存在重复官方编号，请刷新核对后重试。");
    throw error;
  }
}
async function batchFor(tx: Tx, actor: SessionUser, batchId: string, write: boolean) {
  const [batch] = await tx.select().from(batches).where(eq(batches.id, batchId)).for(write ? "update" : "share");
  if (!batch) fail("BATCH_NOT_FOUND", 404, "批次不存在。");
  const current = await authorizeAwardActor(tx, actor, batch.competitionId);
  if (write) assertOfficialAwardWritesEnabled();
  if (batch.status === "voided") fail("BATCH_VOIDED", 409, "批次已撤销。");
  return { batch, current };
}
async function rowFor(tx: Tx, batchId: string, rowId: string) {
  const [row] = await tx.select().from(rows).where(and(eq(rows.id, rowId), eq(rows.batchId, batchId)));
  if (!row) fail("ROW_SCOPE_DENIED", 403, "该行不属于本批次。");
  return row;
}
function originalFields(row: Pick<Row, "parsedJson" | "rawCiphertext">): AwardFields {
  const parsed = row.parsedJson as Parsed;
  if (parsed.fieldsCiphertext) return awardDraftInput.parse(JSON.parse(decryptAwardSource(parsed.fieldsCiphertext)));
  // Old manual drafts can be recovered exactly. Other old masked imports need a fresh import.
  const raw = decryptAwardSource(row.rawCiphertext);
  let recovered: unknown;
  try { recovered = JSON.parse(raw); } catch { /* text/CSV source */ }
  const manual = awardDraftInput.safeParse(recovered);
  if (manual.success) return manual.data;
  if (parsed.fields.studentNo || "studentNoMasked" in parsed.fields || parsed.fields.recipients?.some(v => v.studentNo || "studentNoMasked" in v)) fail("SOURCE_REIMPORT_REQUIRED", 409, "旧草稿缺少结构化加密身份，请保留来源并重新导入核对。");
  return awardDraftInput.parse(parsed.fields);
}
function resolutionFor(row: Pick<Row, "parsedJson">): Resolution | undefined {
  const encrypted = (row.parsedJson as Parsed).resolutionCiphertext;
  return encrypted ? JSON.parse(decryptAwardSource(encrypted)) as Resolution : undefined;
}
function advisorSelections(resolution?: Resolution) {
  return (resolution?.advisors ?? []).map(value => value.decision === "manual" ? value : {
    decision: value.decision, sourceAdvisorIndex: value.sourceAdvisorIndex, candidate: pointerDto(value.candidate),
  });
}
/** Keep the original and the last decision distinct. Never return reasons, school codes or complete identifiers. */
export function previewAwardResolution(row: Row, match?: Awaited<ReturnType<typeof awardMatcher>>) {
  const resolution = resolutionFor(row), original = originalFields(row);
  const fields = resolution?.fields ?? original;
  return {
    originalFields: redactedAwardFields(original), advisorSelections: advisorSelections(resolution),
    matchStatuses: row.rowStatus === "pending" && match ? awardRecipients(fields).map(recipient => candidateStatus(match(recipient, fields.subTrack))) : undefined,
    recipientSelections: (resolution?.recipients ?? []).map(choice => ({
      recipientIndex: choice.recipientIndex, sourceRecipientIndex: choice.sourceRecipientIndex ?? null,
      selectedCandidate: choice.candidate ? pointerDto(choice.candidate) : null, verificationMethod: choice.verification?.method ?? null,
    })),
  };
}
// Only an unchanged complete list can retain its original positions without an explicit mapping.
function recipientSource(originals: ReturnType<typeof awardRecipients>, recipients: ReturnType<typeof awardRecipients>, choice: Resolution["recipients"][number]) {
  return choice.sourceRecipientIndex !== undefined ? choice.sourceRecipientIndex : fingerprint(originals) === fingerprint(recipients) ? choice.recipientIndex : undefined;
}
async function audit(tx: Tx, actor: SessionUser, competitionId: string, subjectType: "row" | "batch" | "award" | "person", subjectId: string, action: string, beforeVersion: number | null, afterVersion: number, history: unknown, requestId: string = randomUUID(), details: Record<string, unknown> = {}) {
  await tx.insert(audits).values({ competitionId, subjectType, subjectId, action, actorUserId: actor.id!, beforeVersion, afterVersion, requestId, reason: action, changesJson: { ...details, historyCiphertext: encryptAwardSource(JSON.stringify(history)) } });
}

async function revisionFor(tx: Tx, competitionId: string, fields: AwardFields, pointer: AwardPointer) {
  const [registration] = await tx.select().from(registrations).where(eq(registrations.id, pointer.registrationId)).for("share");
  if (!registration || registration.competitionId !== competitionId) fail("REGISTRATION_SCOPE_DENIED", 403, "报名不属于该比赛。");
  if (!pointer.historical && (registration.revisionNo !== pointer.revisionNo || !["submitted", "approved"].includes(registration.status))) fail("REGISTRATION_REVISION_CONFLICT", 409, "报名修订或状态已改变，请重新核对或明确选择历史快照。");
  if (pointer.historical && !pointer.historyReason?.trim()) fail("HISTORY_REASON_REQUIRED", 422, "使用历史报名必须说明原因。");
  const [revision] = await tx.select().from(registrationRevisions).where(and(eq(registrationRevisions.registrationId, registration.id), eq(registrationRevisions.revisionNo, pointer.revisionNo))).for("share");
  if (!revision) fail("REVISION_NOT_FOUND", 409, "报名修订快照不存在。");
  const subTrack = revision.payloadSnapshotJson.selectedSubTrack;
  if (fields.subTrack && normalizeAwardMatch(fields.subTrack) !== normalizeAwardMatch(typeof subTrack === "string" ? subTrack : "")) fail("SUB_TRACK_CONFLICT", 422, "报名赛道与官方行不一致。");
  return { registration, revision, ...awardRevisionCandidates(registration, revision) };
}

function candidateStatus(relevant: { conflicts: string[] }[]) {
  return relevant.length === 0 ? "unmatched" : relevant.some(c => c.conflicts.length) ? "conflict" : relevant.length === 1 ? "suggested" : "ambiguous";
}

// One bounded registration read per page. Index only in this authorized transaction, never in a shared cache.
export async function awardMatcher(tx: Tx, competitionId: string, subTrack?: string | null) {
  const snapshots = await tx.select({
    registration: { id: registrations.id, applicantUserId: registrations.applicantUserId },
    revision: { revisionNo: registrationRevisions.revisionNo, applicantSnapshotJson: registrationRevisions.applicantSnapshotJson,
      teamSnapshotJson: registrationRevisions.teamSnapshotJson, payloadSnapshotJson: registrationRevisions.payloadSnapshotJson },
  }).from(registrations).innerJoin(registrationRevisions, and(eq(registrationRevisions.registrationId, registrations.id), eq(registrationRevisions.revisionNo, registrations.revisionNo)))
    .where(and(eq(registrations.competitionId, competitionId), inArray(registrations.status, ["submitted", "approved"]),
      subTrack ? sql`${registrationRevisions.payloadSnapshotJson}->>'selectedSubTrack' = ${subTrack}` : undefined)).orderBy(asc(registrations.id)).limit(1001);
  if (snapshots.length > 1000) return undefined;
  const index = new Map<string, AwardStudentCandidate[]>();
  for (const { registration, revision } of snapshots) {
    for (const student of awardRevisionCandidates(registration, revision).students) {
      for (const key of ["name:" + normalizeAwardMatch(student.name), student.studentNo && "number:" + normalizeAwardMatch(student.studentNo)]) {
        if (!key) continue;
        if (!index.has(key)) index.set(key, []);
        index.get(key)!.push(student);
      }
    }
  }
  return (recipient: ReturnType<typeof awardRecipients>[number], track?: string | null) => {
    const matches = new Set(index.get("name:" + normalizeAwardMatch(recipient.officialName)));
    if (recipient.studentNo) for (const student of index.get("number:" + normalizeAwardMatch(recipient.studentNo)) ?? []) matches.add(student);
    return [...matches].filter(student => !track || student.subTrack === track)
      .map(student => ({ ...student, conflicts: awardCandidateConflicts(recipient, student) }));
  };
}

export async function getOfficialAwardCandidates(actor: SessionUser, batchId: string, rowId: string, rawQuery: unknown) {
  const query = awardCandidateQuery.parse(rawQuery);
  return transaction(async tx => {
    const { batch, current } = await batchFor(tx, actor, batchId, false);
    const row = await rowFor(tx, batchId, rowId);
    const resolution = resolutionFor(row), fields = resolution?.fields ?? originalFields(row);
    const recipient = awardRecipients(fields)[query.recipientIndex];
    if (!recipient) fail("RECIPIENT_REQUIRED", 422, "请先补全该获奖学生姓名。");
    const candidates: (AwardStudentCandidate & { conflicts: string[] })[] = [];
    let advisorCandidates: { registrationId: string; revisionNo: number; memberPosition: number; name: string; college: string | null; major: string | null }[] = [];
    if (query.registrationId) {
      const [registration] = await tx.select().from(registrations).where(eq(registrations.id, query.registrationId)).for("share");
      if (!registration || registration.competitionId !== batch.competitionId) fail("REGISTRATION_SCOPE_DENIED", 403, "报名不属于该比赛。");
      const snapshot = await revisionFor(tx, batch.competitionId, fields, { registrationId: registration.id, revisionNo: query.revisionNo ?? registration.revisionNo, memberKind: "applicant", memberPosition: 0, historical: Boolean(query.historyReason), historyReason: query.historyReason });
      candidates.push(...snapshot.students.map(candidate => ({ ...candidate, historical: Boolean(query.historyReason), historyReason: query.historyReason, conflicts: awardCandidateConflicts(recipient, candidate) })));
      // A query alone cannot turn an unrelated team's teachers into candidates.
      if (resolution?.recipients.some(v => v.candidate?.registrationId === registration.id && v.candidate.revisionNo === snapshot.revision.revisionNo)) advisorCandidates = snapshot.advisors.map(v => ({ ...v, registrationId: registration.id, revisionNo: snapshot.revision.revisionNo }));
    } else {
      const match = await awardMatcher(tx, batch.competitionId, fields.subTrack);
      if (!match) throw new OfficialAwardError("CANDIDATE_LIMIT", 413, "报名过多，请明确选择报名 UUID 后查询。");
      candidates.push(...match(recipient, fields.subTrack));
    }
    if (candidates.length > 100) throw new OfficialAwardError("CANDIDATE_LIMIT", 413, "候选过多，请明确选择报名 UUID 后查询。");
    const relevant = candidates.filter(c => normalizeAwardMatch(c.name) === normalizeAwardMatch(recipient.officialName) || (recipient.studentNo && c.studentNo && normalizeAwardMatch(recipient.studentNo) === normalizeAwardMatch(c.studentNo)));
    const rowStatus = candidateStatus(relevant);
    const grant = assertCanManageOfficialAwards(current, batch.competitionId);
    await tx.insert(eventLogs).values({ userId: actor.id!, eventType: "admin.official_awards.candidates", targetType: "competition", targetId: batch.competitionId, sourcePage: "/api/admin/official-awards/imports/[batchId]/rows/[rowId]/candidates", metadataJson: { grantId: grant.id, batchId, rowId, recipientIndex: query.recipientIndex, candidateCount: candidates.length, requestId: randomUUID() } });
    const selected = resolution?.recipients.find(v => v.recipientIndex === query.recipientIndex);
    const originals = awardRecipients(originalFields(row));
    const sourceIndex = recipientSource(originals, awardRecipients(fields), selected ?? { recipientIndex: query.recipientIndex, decision: "manual" });
    const original = sourceIndex == null ? undefined : originals[sourceIndex];
    return awardCandidatesResult.parse({
      rowId, rowVersion: row.version, batchVersion: batch.version, recipientIndex: query.recipientIndex, sourceRecipientIndex: sourceIndex ?? null, rowStatus,
      official: original ? redactedAwardFields({ recipients: [original] }).recipients![0] : null,
      corrected: redactedAwardFields({ recipients: [recipient] }).recipients![0], selectedCandidate: selected?.candidate ? pointerDto(selected.candidate) : null, verificationMethod: selected?.verification?.method ?? null,
      candidates: candidates.map(candidate => ({ ...pointerDto(candidate), name: candidate.name, subTrack: candidate.subTrack, college: candidate.college, major: candidate.major, grade: candidate.grade, school: candidate.school, conflicts: candidate.conflicts, studentNoMasked: candidate.studentNo ? maskStudentNo(candidate.studentNo) : null })), advisorCandidates,
      advisorSelections: advisorSelections(resolution),
    });
  });
}

async function prepareResolution(tx: Tx, competitionId: string, row: Row, resolution: Resolution) {
  const originals = awardRecipients(originalFields(row)), recipients = awardRecipients(resolution.fields);
  if (!recipients.length || recipients.length !== resolution.recipients.length || new Set(resolution.recipients.map(v => v.recipientIndex)).size !== recipients.length) fail("RECIPIENT_REVIEW_REQUIRED", 422, "每位获奖学生都必须逐个选择报名或人工核实。");
  const result: { member: Member; identity?: Identity; accountUserId?: string | null }[] = [];
  const selected = new Map<string, AwardPointer>();
  const usedSources = new Set<number>();
  for (const choice of resolution.recipients) {
    const recipient = recipients[choice.recipientIndex];
    if (!recipient) fail("INVALID_RECIPIENT", 422, "获奖学生位置不合法。");
    const sourceIndex = recipientSource(originals, recipients, choice);
    if (sourceIndex === undefined) fail("RECIPIENT_SOURCE_REQUIRED", 422, "学生字段已改变，请逐个指定原始学生位置；新增人工学生明确使用 null。");
    if (sourceIndex !== null && (!originals[sourceIndex] || usedSources.has(sourceIndex))) fail("INVALID_RECIPIENT_SOURCE", 422, "原始学生位置不存在或被重复使用。");
    if (sourceIndex !== null) usedSources.add(sourceIndex);
    const original = sourceIndex === null ? undefined : originals[sourceIndex];
    let candidate: AwardStudentCandidate | undefined;
    if (choice.candidate) {
      const snapshot = await revisionFor(tx, competitionId, resolution.fields, choice.candidate);
      candidate = snapshot.students.find(c => c.memberKind === choice.candidate!.memberKind && c.memberPosition === choice.candidate!.memberPosition);
      if (!candidate) fail("INVALID_CANDIDATE", 422, "候选不是该修订中的学生或为重复队长。");
      if (awardCandidateConflicts(recipient, candidate).length) fail("CANDIDATE_CONFLICT", 422, "姓名、学号或学校存在冲突，请纠错或人工核实后再选择。");
      selected.set(`${candidate.registrationId}:${candidate.revisionNo}`, choice.candidate);
    }
    const studentNo = recipient.studentNo || candidate?.studentNo || null;
    const identityInput = choice.verification;
    let identity: Identity | undefined;
    if (identityInput) {
      const userId = identityInput.method === "account" ? candidate?.accountUserId : null;
      if (identityInput.method === "account" && !userId) fail("IDENTITY_EVIDENCE_REQUIRED", 422, "账号核验必须来自该报名的申请人快照。");
      if (identityInput.method === "student_no" && (!studentNo?.trim() || /\*|shadow-/i.test(studentNo) || !identityInput.schoolCode?.trim())) fail("IDENTITY_EVIDENCE_REQUIRED", 422, "学号核验必须提供经人工核实的学校作用域和完整学号。");
      identity = { userId: userId ?? null, schoolCode: identityInput.schoolCode?.trim() ?? null, studentNoHmac: identityInput.schoolCode && studentNo ? awardStudentNoHmac(identityInput.schoolCode, normalizeAwardMatch(studentNo)) : null, studentNo, name: recipient.officialName, method: identityInput.method, reason: identityInput.reason };
    }
    result.push({ identity, accountUserId: candidate?.accountUserId, member: { awardId: "", sortOrder: choice.recipientIndex, officialName: original?.officialName ?? recipient.officialName, displayName: recipient.officialName,
      studentNoHash: studentNo ? hashStudentNoLookup(studentNo) : null, studentNoCiphertext: studentNo ? encryptAwardSource(studentNo) : null,
      ...awardSnapshot(recipient, original, candidate), identityState: "unverified", personId: null,
      sourceRegistrationId: candidate?.registrationId ?? null, sourceRevisionNo: candidate?.revisionNo ?? null, sourceMemberKind: candidate?.memberKind ?? null, sourceMemberPosition: candidate?.memberPosition ?? null } });
  }
  const teachers: PreparedAdvisor[] = [];
  const usedAdvisorSources = new Set<number>();
  for (const [position, choice] of (resolution.advisors ?? []).entries()) {
    const sourceIndex = choice.sourceAdvisorIndex;
    const originalName = sourceIndex == null ? null : originalFields(row).advisorNames?.[sourceIndex];
    if (originalName === undefined || (sourceIndex != null && usedAdvisorSources.has(sourceIndex))) fail("INVALID_ADVISOR_SOURCE", 422, "原始老师位置不存在或被重复使用。");
    if (sourceIndex != null) usedAdvisorSources.add(sourceIndex);
    if (choice.decision === "manual") teachers.push({ awardId: "", sortOrder: position, officialName: originalName, displayName: choice.displayName, collegeSnapshot: choice.college ?? null, majorSnapshot: choice.major ?? null, snapshotSource: originalName === choice.displayName ? "official" : "manual" });
    else {
      const selectedPointer = selected.get(`${choice.candidate.registrationId}:${choice.candidate.revisionNo}`);
      if (!selectedPointer || choice.candidate.historical !== selectedPointer.historical) fail("ADVISOR_SCOPE_DENIED", 422, "老师只能来自已逐个选中的学生所属报名及相同修订。");
      const snapshot = await revisionFor(tx, competitionId, resolution.fields, { ...selectedPointer, memberPosition: choice.candidate.memberPosition });
      const teacher = snapshot.advisors.find(v => v.memberPosition === choice.candidate.memberPosition);
      if (!teacher) fail("INVALID_ADVISOR", 422, "该修订中不存在所选指导老师。");
      teachers.push({ awardId: "", sortOrder: position, officialName: originalName, displayName: teacher.name, collegeSnapshot: teacher.college, majorSnapshot: teacher.major, snapshotSource: "registration", sourceRegistrationId: snapshot.registration.id, sourceRevisionNo: snapshot.revision.revisionNo, sourcePosition: teacher.memberPosition });
    }
  }
  return { students: result, teachers };
}

export async function patchOfficialAwardRow(actor: SessionUser, batchId: string, rowId: string, raw: unknown) {
  const input = awardRowPatchInput.parse(raw);
  return transaction(async tx => {
    const { batch, current } = await batchFor(tx, actor, batchId, true), row = await rowFor(tx, batchId, rowId);
    if (row.version !== input.expectedVersion || row.awardId || row.rowStatus === "confirmed") fail("ROW_VERSION_CONFLICT", 409, "该行已改变或已确认，请刷新核对。");
    const parsed = row.parsedJson as Parsed;
    const prior = resolutionFor(row), original = originalFields(row);
    const originals = awardRecipients(original);
    const fields = awardDraftInput.parse({ ...(prior?.fields ?? original), ...input.fields });
    // A masked value is display-only. Carry an omitted number by explicit original identity, never by array order.
    if (input.decision === "resolve" && input.fields?.recipients) {
      const previous = prior && awardRecipients(prior.fields);
      for (const { recipientIndex, sourceRecipientIndex: source } of input.recipients!) {
        const recipient = fields.recipients?.[recipientIndex];
        if (!recipient || recipient.studentNo !== undefined || source == null) continue;
        const saved = prior?.recipients.find(choice => choice.sourceRecipientIndex === source);
        const owner = saved ? previous?.[saved.recipientIndex] : originals[source];
        if (owner?.studentNo !== undefined) recipient.studentNo = owner.studentNo;
      }
    }
    if (input.sourceRecipientIndex === null && !fields.recipients && input.fields?.studentNo === undefined) delete fields.studentNo;
    const recipients = awardRecipients(fields);
    const choices = input.decision === "resolve" ? input.recipients! : input.decision === "choose_candidate" ? [{ recipientIndex: 0, sourceRecipientIndex: input.sourceRecipientIndex, decision: "choose_candidate" as const, candidate: input.candidate }] : recipients.map((_, recipientIndex) => ({ recipientIndex, sourceRecipientIndex: input.sourceRecipientIndex, decision: "manual" as const }));
    const teacherChoices = input.advisors ?? (input.fields?.advisorNames === undefined ? prior?.advisors : undefined);
    const resolution: Resolution = { fields, recipients: choices.map(choice => ({ ...choice, sourceRecipientIndex: recipientSource(originals, recipients, choice) })), advisors: teacherChoices };
    let rowStatus = input.decision === "ignore" ? "ignored" : "pending";
    if (!["ignore", "clear"].includes(input.decision)) {
      await prepareResolution(tx, batch.competitionId, row, resolution);
      if (teacherChoices !== undefined) rowStatus = "ready";
    }
    const nextParsed = { ...parsed, fields: redactedAwardFields(fields), errors: [], warnings: teacherChoices === undefined ? ["ADVISOR_REVIEW_REQUIRED"] : [], resolutionCiphertext: encryptAwardSource(JSON.stringify(["clear", "ignore"].includes(input.decision) ? { fields, recipients: [] } : resolution)) };
    await tx.update(rows).set({ parsedJson: nextParsed, groupKey: fields.groupKey ?? null, rowStatus, version: row.version + 1, updatedAt: new Date() }).where(eq(rows.id, rowId));
    const remaining = await tx.select({ status: rows.rowStatus }).from(rows).where(eq(rows.batchId, batchId));
    const status = remaining.every(r => ["confirmed", "ignored"].includes(r.status)) ? "confirmed" : remaining.some(r => r.status === "confirmed") ? "partially_confirmed" : "draft";
    await tx.update(batches).set({ version: batch.version + 1, status, updatedAt: new Date() }).where(eq(batches.id, batchId));
    await audit(tx, actor, batch.competitionId, "row", rowId, `row.${input.decision}`, row.version, row.version + 1, { before: parsed, after: nextParsed, note: input.note }, undefined, { batchId, batchVersion: batch.version + 1 });
    assertCanManageOfficialAwards(current, batch.competitionId);
    return { rowId, version: row.version + 1, rowStatus, batchVersion: batch.version + 1 };
  });
}

async function personFor(tx: Tx, actor: SessionUser, competitionId: string, identity: Identity) {
  const predicate = or(identity.userId ? eq(persons.userId, identity.userId) : undefined, identity.studentNoHmac ? and(eq(persons.schoolCode, identity.schoolCode!), eq(persons.studentNoHmac, identity.studentNoHmac)) : undefined)!;
  const existing = await tx.select().from(persons).where(predicate).for("update");
  if (existing.length > 1 || existing.some(p => normalizeAwardMatch(p.verifiedName) !== normalizeAwardMatch(identity.name) || (p.userId && identity.userId && p.userId !== identity.userId) || (p.studentNoHmac && identity.studentNoHmac && p.studentNoHmac !== identity.studentNoHmac))) fail("PERSON_IDENTITY_CONFLICT", 409, "稳定身份存在冲突，需人工核查，不按姓名归并。");
  const values = { userId: identity.userId ?? existing[0]?.userId ?? null, schoolCode: identity.schoolCode ?? existing[0]?.schoolCode ?? null, studentNoHmac: identity.studentNoHmac ?? existing[0]?.studentNoHmac ?? null, studentNoCiphertext: identity.studentNo ? encryptAwardSource(identity.studentNo) : existing[0]?.studentNoCiphertext ?? null, verifiedName: identity.name, verifyMethod: identity.method, verifiedBy: actor.id!, verifiedAt: new Date() };
  if (existing[0]) {
    if ((!existing[0].userId && values.userId) || (!existing[0].studentNoHmac && values.studentNoHmac)) {
      await tx.update(persons).set(values).where(eq(persons.id, existing[0].id));
      await audit(tx, actor, competitionId, "person", existing[0].id, "person.verified", null, 1, { before: existing[0], after: values, reason: identity.reason });
    }
    return existing[0].id;
  }
  const [person] = await tx.insert(persons).values(values).returning({ id: persons.id });
  await audit(tx, actor, competitionId, "person", person.id, "person.created", null, 1, { identity });
  return person.id;
}

export async function commitOfficialAwards(actor: SessionUser, batchId: string, idempotencyKey: string, raw: unknown) {
  const input = awardCommitInput.parse(raw);
  awardUuid.parse(idempotencyKey);
  return transaction(async tx => {
    const { batch, current } = await batchFor(tx, actor, batchId, true);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`official-award-commit:${batch.competitionId}`}, 0))`);
    const hash = fingerprint(input);
    const [prior] = await tx.select().from(audits).where(and(eq(audits.subjectType, "batch"), eq(audits.subjectId, batchId), eq(audits.action, "batch.committed"), eq(audits.actorUserId, actor.id!), eq(audits.requestId, idempotencyKey)));
    if (prior) {
      const changes = prior.changesJson as { requestHash: string; result: { createdAwardIds: string[]; skippedRows: string[]; batchVersion: number; remainingUnresolved: number } };
      if (changes.requestHash !== hash) fail("IDEMPOTENCY_CONFLICT", 409, "幂等键已用于其他确认内容。");
      return changes.result;
    }
    if (batch.version !== input.expectedBatchVersion) fail("BATCH_VERSION_CONFLICT", 409, "批次已改变，请刷新后逐项核对。");
    const allRows = await tx.select().from(rows).where(eq(rows.batchId, batchId)).orderBy(asc(rows.rowNo));
    const selectedRows = allRows.filter(row => input.selectedRowIds.includes(row.id));
    if (selectedRows.length !== input.selectedRowIds.length) fail("ROW_SCOPE_DENIED", 403, "选中行不属于本批次。");
    if (selectedRows.some(row => row.rowStatus !== "ready" || row.awardId)) fail("ROW_NOT_READY", 409, "选中行尚未逐个核实或已确认。");
    validateAwardGroups(input.selectedRowIds, input.grouping, allRows.filter(row => row.rowStatus !== "ignored"), batch.rowLayout);
    const groups = [];
    for (const group of input.grouping) {
      const sourceRows = selectedRows.filter(row => group.rowIds.includes(row.id));
      const resolutions = sourceRows.map(row => resolutionFor(row));
      if (resolutions.some(value => !value || value.advisors === undefined)) fail("ROW_NOT_READY", 409, "缺少完整的学生和老师决议。");
      const fields = resolutions[0]!.fields;
      for (const value of resolutions) {
        if (value!.fields.awardKind && value!.fields.awardKind !== group.kind) fail("GROUP_FIELDS_CONFLICT", 422, "同组各行奖种必须与确认类型一致。");
        for (const key of ["awardYear", "awardDate", "subTrack", "teamName", "awardTitleRaw", "levelRaw", "levelCode", "externalAwardNo"] as const) {
          if ((value!.fields[key] ?? null) !== (fields[key] ?? null)) fail("GROUP_FIELDS_CONFLICT", 422, "同组奖项字段存在冲突，请先逐行纠正。");
        }
      }
      if ((fields.levelRaw ?? null) !== group.levelRaw || (fields.awardKind && fields.awardKind !== group.kind) || (!fields.awardTitleRaw?.trim() && !fields.levelRaw?.trim() && (!fields.levelCode || fields.levelCode === "unclassified"))) fail("AWARD_REVIEW_REQUIRED", 422, "请明确核实奖项、类型和原等级，不能仅凭姓名确认。");
      const prepared = await Promise.all(sourceRows.map((row, index) => prepareResolution(tx, batch.competitionId, row, resolutions[index]!)));
      const students = prepared.flatMap(p => p.students), teachers = prepared.flatMap(p => p.teachers);
      if (students.length > 100 || (group.kind === "individual" && students.length !== 1)) fail("INVALID_AWARD_MEMBERS", 422, "个人奖须恰好一位学生；团队学生数量超限。");
      const sourceKeys = students.map(v => v.member.sourceRegistrationId ? `${v.member.sourceRegistrationId}:${v.member.sourceRevisionNo}:${v.member.sourceMemberKind}:${v.member.sourceMemberPosition}` : null).filter(Boolean);
      if (new Set(sourceKeys).size !== sourceKeys.length) fail("DUPLICATE_RECIPIENT", 422, "同一报名学生不能在一个奖项中重复计数。");
      const accountIds = students.map(v => v.accountUserId).filter(Boolean);
      if (new Set(accountIds).size !== accountIds.length) fail("DUPLICATE_RECIPIENT", 422, "同一申请人不能在一个奖项中重复计数。");
      const revisionByRegistration = new Map<string, number>();
      for (const { member } of students) if (member.sourceRegistrationId && member.sourceRevisionNo) {
        const previous = revisionByRegistration.get(member.sourceRegistrationId);
        if (previous && previous !== member.sourceRevisionNo) fail("GROUP_REVISION_CONFLICT", 422, "同一奖项不能混用同一报名的不同修订，请核实一个明确版本。");
        revisionByRegistration.set(member.sourceRegistrationId, member.sourceRevisionNo);
      }
      if (!fields.externalAwardNo && !input.independentReason) {
        const existing = await tx.select({ id: awards.id }).from(awards).where(and(eq(awards.competitionId, batch.competitionId), effectiveOfficialAward, eq(awards.awardKind, group.kind), fields.awardYear ? eq(awards.awardYear, fields.awardYear) : sql`${awards.awardYear} IS NULL`, fields.levelRaw ? eq(awards.levelRaw, fields.levelRaw) : sql`${awards.levelRaw} IS NULL`)).limit(1);
        const duplicates = batch.sourceSha256 ? await tx.select({ id: batches.id }).from(batches).where(and(eq(batches.competitionId, batch.competitionId), eq(batches.sourceSha256, batch.sourceSha256), sql`${batches.id} <> ${batch.id}`)).limit(1) : [];
        if (existing.length || duplicates.length) fail("POSSIBLE_DUPLICATE", 409, "可能重复的来源或奖项，请核查后提供独立新增理由。");
      }
      groups.push({ group, sourceRows, fields, students, teachers });
    }
    // Stable, globally ordered identity locks avoid cross-batch multi-person deadlocks.
    const identityKeys = [...new Set(groups.flatMap(g => g.students.flatMap(s => s.identity ? [s.identity.userId && `u:${s.identity.userId}`, s.identity.studentNoHmac && `s:${s.identity.schoolCode}:${s.identity.studentNoHmac}`].filter((v): v is string => Boolean(v)) : [])))].sort();
    for (const key of identityKeys) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`official-award-person:${key}`}, 0))`);
    const createdAwardIds: string[] = [];
    for (const { group, sourceRows, fields, students, teachers } of groups) {
      const [award] = await tx.insert(awards).values({ competitionId: batch.competitionId, originBatchId: batchId, awardKind: group.kind, teamName: fields.teamName, awardYear: fields.awardYear, awardDate: fields.awardDate, subTrack: fields.subTrack, awardTitleRaw: fields.awardTitleRaw, levelRaw: fields.levelRaw, levelCode: fields.levelCode ?? "unclassified", externalAwardNo: fields.externalAwardNo?.trim() || null, confirmedBy: actor.id! }).returning();
      const resolvedMembers: Member[] = [];
      for (const [position, item] of students.entries()) {
        const personId = item.identity ? await personFor(tx, actor, batch.competitionId, item.identity) : null;
        if (personId && resolvedMembers.some(m => m.personId === personId)) fail("DUPLICATE_RECIPIENT", 422, "同一已核实人物不能在一个奖项中重复计数。");
        resolvedMembers.push({ ...item.member, awardId: award.id, sortOrder: position, personId, identityState: personId ? "verified" : "unverified" });
      }
      await tx.insert(members).values(resolvedMembers);
      const uniqueTeachers = teachers.filter((teacher, index) => !teacher.sourceRegistrationId || teachers.findIndex(other => other.sourceRegistrationId === teacher.sourceRegistrationId && other.sourceRevisionNo === teacher.sourceRevisionNo && other.sourcePosition === teacher.sourcePosition) === index);
      if (uniqueTeachers.length > 20) fail("INVALID_AWARD_ADVISORS", 422, "每个奖项最多二十位经核实老师。");
      if (uniqueTeachers.length) await tx.insert(advisors).values(uniqueTeachers.map((teacher, position) => { const value = { ...teacher, awardId: award.id, sortOrder: position }; delete value.sourcePosition; return value; }));
      for (const row of sourceRows) {
        await tx.update(rows).set({ awardId: award.id, rowStatus: "confirmed", version: row.version + 1, updatedAt: new Date() }).where(eq(rows.id, row.id));
        await audit(tx, actor, batch.competitionId, "row", row.id, "row.confirmed", row.version, row.version + 1, { resolution: resolutionFor(row) }, idempotencyKey, { awardId: award.id });
      }
      await audit(tx, actor, batch.competitionId, "award", award.id, "award.confirmed", null, 1, { award, members: resolvedMembers, advisors: uniqueTeachers }, idempotencyKey, { rowIds: sourceRows.map(r => r.id) });
      createdAwardIds.push(award.id);
    }
    const remainingUnresolved = allRows.filter(row => !input.selectedRowIds.includes(row.id) && !["confirmed", "ignored"].includes(row.rowStatus)).length;
    const result = { createdAwardIds, skippedRows: [] as string[], batchVersion: batch.version + 1, remainingUnresolved };
    await tx.update(batches).set({ version: result.batchVersion, status: remainingUnresolved ? "partially_confirmed" : "confirmed", updatedAt: new Date() }).where(eq(batches.id, batchId));
    await audit(tx, actor, batch.competitionId, "batch", batchId, "batch.committed", batch.version, result.batchVersion, { reason: input.independentReason }, idempotencyKey, { requestHash: hash, result });
    assertCanManageOfficialAwards(current, batch.competitionId);
    return result;
  });
}

export async function getOfficialAwardCompetition(awardId: string) {
  const [award] = await getDb().select({ competitionId: awards.competitionId }).from(awards).where(eq(awards.id, awardId));
  if (!award) fail("AWARD_NOT_FOUND", 404, "奖项不存在。");
  return award.competitionId;
}

export async function changeOfficialAward(actor: SessionUser, awardId: string, operation: "patch" | "void", raw: unknown) {
  const input = operation === "patch" ? awardPatchInput.parse(raw) : awardVoidInput.parse(raw);
  return transaction(async tx => {
    const [award] = await tx.select().from(awards).where(eq(awards.id, awardId)).for("update");
    if (!award) fail("AWARD_NOT_FOUND", 404, "奖项不存在。");
    const current = await authorizeAwardActor(tx, actor, award.competitionId);
    assertOfficialAwardWritesEnabled();
    if (award.version !== input.expectedVersion || award.status !== "confirmed") fail("AWARD_VERSION_CONFLICT", 409, "奖项已改变或已撤销，请刷新核对。");
    const beforeMembers = await tx.select().from(members).where(eq(members.awardId, awardId)).orderBy(asc(members.sortOrder));
    const beforeAdvisors = await tx.select().from(advisors).where(eq(advisors.awardId, awardId)).orderBy(asc(advisors.sortOrder));
    if (operation === "void") await tx.update(awards).set({ status: "voided", voidReason: "人工撤销，原因保存在加密审计中", version: award.version + 1, updatedAt: new Date() }).where(eq(awards.id, awardId));
    else {
      const patch = input as z.infer<typeof awardPatchInput>;
      if (patch.fields.subTrack !== undefined && patch.fields.subTrack !== award.subTrack && beforeMembers.some(v => v.sourceRegistrationId)) fail("SUB_TRACK_CONFLICT", 422, "已有报名来源的赛道不能直接改写，请撤销并重新核对来源。");
      const seen = new Set<string>();
      let nextPosition = Math.max(-1, ...beforeMembers.map(m => m.sortOrder)) + 1;
      for (const command of patch.members ?? []) {
        if (command.operation === "create") {
          const recipient = command.fields, studentNo = recipient.studentNo || null;
          await tx.insert(members).values({ awardId, sortOrder: nextPosition++, officialName: recipient.officialName, displayName: recipient.officialName, studentNoHash: studentNo ? hashStudentNoLookup(studentNo) : null, studentNoCiphertext: studentNo ? encryptAwardSource(studentNo) : null, ...awardSnapshot(recipient, undefined) });
          continue;
        }
        const member = beforeMembers.find(v => v.id === command.memberId);
        if (!member || seen.has(command.memberId)) fail("MEMBER_SCOPE_DENIED", 422, "成员不属于该奖项或重复修改。");
        seen.add(command.memberId);
        if (command.operation === "remove") { await tx.delete(members).where(eq(members.id, member.id)); continue; }
        const fields = command.fields;
        const sources = { ...(member.snapshotSourcesJson as Record<string, string>) };
        const changes: Partial<Member> = {};
        for (const key of ["school", "college", "major", "grade"] as const) if (fields[key] !== undefined) { changes[`${key}Snapshot`] = fields[key] || null; sources[key] = fields[key] ? "manual" : "unknown"; }
        if (fields.displayName !== undefined) changes.displayName = fields.displayName;
        if (fields.studentNo !== undefined) { changes.studentNoCiphertext = fields.studentNo ? encryptAwardSource(fields.studentNo) : null; changes.studentNoHash = fields.studentNo ? hashStudentNoLookup(fields.studentNo) : null; }
        if ((fields.displayName !== undefined && fields.displayName !== member.displayName) || fields.studentNo !== undefined || (fields.school !== undefined && fields.school !== member.schoolSnapshot)) Object.assign(changes, { personId: null, identityState: "unverified", sourceRegistrationId: null, sourceRevisionNo: null, sourceMemberKind: null, sourceMemberPosition: null });
        await tx.update(members).set({ ...changes, snapshotSourcesJson: sources, snapshotSource: "manual" }).where(eq(members.id, member.id));
      }
      const afterMembers = await tx.select({ id: members.id }).from(members).where(eq(members.awardId, awardId));
      if (!afterMembers.length || afterMembers.length > 100 || ((patch.fields.awardKind ?? award.awardKind) === "individual" && afterMembers.length !== 1)) fail("INVALID_AWARD_MEMBERS", 422, "奖项必须保留合法的逐个核实学生列表。");
      if (patch.advisors !== undefined) {
        const seenAdvisors = new Set<string>();
        const replacements = patch.advisors.map((value, index) => {
          const previous = value.advisorId ? beforeAdvisors.find(advisor => advisor.id === value.advisorId) : undefined;
          if (value.advisorId && (!previous || seenAdvisors.has(value.advisorId))) fail("ADVISOR_SCOPE_DENIED", 422, "老师不属于该奖项或重复修改。");
          if (value.advisorId) seenAdvisors.add(value.advisorId);
          const changed = previous && (value.displayName !== previous.displayName || (value.college !== undefined && value.college !== previous.collegeSnapshot) || (value.major !== undefined && value.major !== previous.majorSnapshot));
          return { ...previous, id: previous?.id ?? randomUUID(), awardId, sortOrder: index, officialName: previous?.officialName ?? null,
            displayName: value.displayName, collegeSnapshot: value.college === undefined ? previous?.collegeSnapshot ?? null : value.college,
            majorSnapshot: value.major === undefined ? previous?.majorSnapshot ?? null : value.major,
            snapshotSource: !previous || changed ? "manual" : previous.snapshotSource,
            sourceRegistrationId: changed ? null : previous?.sourceRegistrationId ?? null, sourceRevisionNo: changed ? null : previous?.sourceRevisionNo ?? null };
        });
        await tx.delete(advisors).where(eq(advisors.awardId, awardId));
        if (replacements.length) await tx.insert(advisors).values(replacements);
      }
      await tx.update(awards).set({ ...patch.fields, awardKind: patch.fields.awardKind ?? award.awardKind, externalAwardNo: patch.fields.externalAwardNo === undefined ? award.externalAwardNo : patch.fields.externalAwardNo?.trim() || null, version: award.version + 1, updatedAt: new Date() }).where(eq(awards.id, awardId));
    }
    const [after] = await tx.select().from(awards).where(eq(awards.id, awardId));
    const afterMembers = await tx.select().from(members).where(eq(members.awardId, awardId));
    const afterAdvisors = await tx.select().from(advisors).where(eq(advisors.awardId, awardId));
    await audit(tx, actor, award.competitionId, "award", awardId, `award.${operation === "void" ? "voided" : "corrected"}`, award.version, award.version + 1, { before: { award, members: beforeMembers, advisors: beforeAdvisors }, after: { award: after, members: afterMembers, advisors: afterAdvisors }, reason: input.reason });
    assertCanManageOfficialAwards(current, award.competitionId);
    return { awardId, version: award.version + 1, status: after.status };
  });
}

type AwardReadQuery = z.infer<typeof awardListQuery> | z.infer<typeof awardExportQuery>;
export type OfficialAwardReadData = {
  awards: (typeof awards.$inferSelect & { cursorConfirmedAt: string })[];
  members: (typeof members.$inferSelect)[]; advisors: (typeof advisors.$inferSelect)[];
  summary: z.infer<typeof officialAwardListDto>["summary"]; hasMore: boolean; nextCursor: string | null;
};
const awardCursor = z.strictObject({ competitionId: awardUuid, filterHash: z.string().regex(/^[a-f0-9]{64}$/), sort: z.enum(["confirmedAt", "awardYear"]), awardId: awardUuid, at: z.iso.datetime(), year: z.number().int().nullable() });

/** One fixed filter defines list totals, cursor pages and both export views. User input is always bound. */
function officialAwardFilter(tx: Tx, competitionId: string, query: AwardReadQuery) {
  if ((query.year !== undefined && query.awardYear !== undefined) || (query.level !== undefined && query.levelCode !== undefined)) throw new OfficialAwardError("INVALID_QUERY", 400, "筛选别名不能同时使用。");
  const year = query.year ?? query.awardYear, level = query.level ?? query.levelCode;
  const searchMember = alias(members, "award_search_member"), searchAdvisor = alias(advisors, "award_search_advisor");
  const pattern = query.q ? `%${escapeOfficialAwardLike(query.q)}%` : undefined;
  const where = and(eq(awards.competitionId, competitionId), effectiveOfficialAward,
    year !== undefined ? eq(awards.awardYear, year) : undefined, level ? eq(awards.levelCode, level) : undefined,
    query.subTrack !== undefined ? eq(awards.subTrack, query.subTrack) : undefined,
    pattern ? or(awardUuid.safeParse(query.q).success ? eq(awards.id, query.q!) : undefined,
      ilike(awards.awardTitleRaw, pattern), ilike(awards.levelRaw, pattern), ilike(awards.teamName, pattern), ilike(awards.externalAwardNo, pattern),
      exists(tx.select({ one: sql`1` }).from(searchMember).where(and(eq(searchMember.awardId, awards.id), or(ilike(searchMember.officialName, pattern), ilike(searchMember.displayName, pattern))))),
      exists(tx.select({ one: sql`1` }).from(searchAdvisor).where(and(eq(searchAdvisor.awardId, awards.id), or(ilike(searchAdvisor.officialName, pattern), ilike(searchAdvisor.displayName, pattern)))))) : undefined)!;
  return { where, hash: fingerprint({ competitionId, year: year ?? null, level: level ?? null, subTrack: query.subTrack ?? null, q: query.q ?? "", sort: query.sort }) };
}

/** Render inside the snapshot; append durable audit and commit before the caller can release any bytes. */
export async function readOfficialAwards<T>(actor: SessionUser, competitionId: string, rawQuery: unknown, mode: "list" | "export", render: (data: OfficialAwardReadData, requestId: string) => T | Promise<T>): Promise<T> {
  const query = mode === "export" ? awardExportQuery.parse(rawQuery) : awardListQuery.parse(rawQuery);
  return transaction(async tx => {
    const current = await authorizeAwardActor(tx, actor, competitionId);
    if (!(await tx.select({ id: competitions.id }).from(competitions).where(eq(competitions.id, competitionId)).for("key share")).length) fail("COMPETITION_NOT_FOUND", 404, "比赛不存在。");
    const filter = officialAwardFilter(tx, competitionId, query);
    const [summary] = await tx.select({ awardCount: countDistinct(awards.id), memberCount: count(members.id), verifiedPersonCount: countDistinct(members.personId), unverifiedMemberCount: sql<number>`count(${members.id}) FILTER (WHERE ${members.personId} IS NULL)`.mapWith(Number) }).from(awards).leftJoin(members, eq(members.awardId, awards.id)).where(filter.where);
    if ("view" in query && (query.view === "award" ? summary.awardCount > OFFICIAL_AWARD_LIMITS.awardExport : summary.memberCount > OFFICIAL_AWARD_LIMITS.memberExport || summary.awardCount > OFFICIAL_AWARD_LIMITS.memberExport)) throw new OfficialAwardError("EXPORT_LIMIT", 413, "结果超出导出限额，请缩小筛选范围。");
    let after;
    if ("cursor" in query && query.cursor) {
      let cursor: z.infer<typeof awardCursor>;
      try { cursor = awardCursor.parse(JSON.parse(decryptAwardSource(query.cursor))); }
      catch (error) {
        if (error instanceof OfficialAwardError && error.status === 503) throw error;
        throw new OfficialAwardError("INVALID_CURSOR", 400, "游标无效，请从当前筛选的第一页重新查询。");
      }
      if (cursor.competitionId !== competitionId || cursor.filterHash !== filter.hash || cursor.sort !== query.sort) throw new OfficialAwardError("CURSOR_FILTER_MISMATCH", 400, "游标与比赛或筛选不一致，请重新查询。");
      // Preserve PostgreSQL microseconds; JS Date truncation would skip rows at a page boundary.
      const earlier = sql`(${awards.confirmedAt}, ${awards.id}) < (${cursor.at}::timestamptz, ${cursor.awardId}::uuid)`;
      after = query.sort === "confirmedAt" ? earlier : cursor.year === null ? and(sql`${awards.awardYear} IS NULL`, earlier) : or(sql`${awards.awardYear} < ${cursor.year}`, sql`${awards.awardYear} IS NULL`, and(eq(awards.awardYear, cursor.year), earlier));
    }
    const pageLimit = "limit" in query ? query.limit : summary.awardCount;
    const selected = await tx.select({ ...getTableColumns(awards), cursorConfirmedAt: sql<string>`to_char(${awards.confirmedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` }).from(awards).where(and(filter.where, after)).orderBy(...(query.sort === "awardYear" ? [sql`${awards.awardYear} DESC NULLS LAST`] : []), desc(awards.confirmedAt), desc(awards.id)).limit(pageLimit + 1);
    const hasMore = mode === "list" && selected.length > pageLimit;
    const page = hasMore ? selected.slice(0, pageLimit) : selected;
    const awardIds = page.map(award => award.id);
    const memberRows = awardIds.length ? await tx.select().from(members).where(inArray(members.awardId, awardIds)).orderBy(asc(members.awardId), asc(members.sortOrder), asc(members.id)) : [];
    const advisorRows = awardIds.length ? await tx.select().from(advisors).where(inArray(advisors.awardId, awardIds)).orderBy(asc(advisors.awardId), asc(advisors.sortOrder), asc(advisors.id)) : [];
    const last = page[page.length - 1];
    const nextCursor = hasMore && last ? encryptAwardSource(JSON.stringify({ competitionId, filterHash: filter.hash, sort: query.sort, awardId: last.id, at: last.cursorConfirmedAt, year: last.awardYear })) : null;
    const requestId = randomUUID();
    const result = await render({ awards: page, members: memberRows, advisors: advisorRows, summary, hasMore, nextCursor }, requestId);
    const grant = assertCanManageOfficialAwards(current, competitionId);
    const exporting = "format" in query;
    await tx.insert(eventLogs).values({ userId: actor.id!, eventType: exporting ? "admin.official_awards.exported" : "admin.official_awards.listed", targetType: "competition", targetId: competitionId, sourcePage: exporting ? "/api/admin/official-awards/competitions/[competitionId]/export" : "/api/admin/official-awards/competitions/[competitionId]", metadataJson: { actorId: actor.id!, grantId: grant.id, competitionId, filterHash: filter.hash, rowCount: exporting && query.view === "member" ? memberRows.length : page.length, awardCount: summary.awardCount, memberCount: summary.memberCount, format: exporting ? query.format : "json", view: exporting ? query.view : "award", requestId, policyVersion: "official-awards-v1", outcome: "allowed" } });
    return result;
  }, "repeatable read");
}

export async function listOfficialAwards(actor: SessionUser, competitionId: string, query: unknown) {
  const writable = officialAwardWritesEnabled();
  return readOfficialAwards(actor, competitionId, query, "list", data => officialAwardListDto.parse({
    competitionId, rowCount: data.awards.length, summary: data.summary, hasMore: data.hasMore, nextCursor: data.nextCursor,
    permissions: { canExport: true, canCorrect: writable, canVoid: writable },
    items: data.awards.map(award => ({
      awardId: award.id, competitionId, originBatchId: award.originBatchId, version: award.version, confirmedAt: award.confirmedAt.toISOString(), updatedAt: award.updatedAt.toISOString(),
      awardKind: award.awardKind, awardTitleRaw: award.awardTitleRaw, levelRaw: award.levelRaw, levelCode: award.levelCode, awardYear: award.awardYear, awardDate: award.awardDate, teamName: award.teamName, subTrack: award.subTrack, externalAwardNo: award.externalAwardNo, status: award.status,
      members: data.members.filter(m => m.awardId === award.id).map(m => ({
        memberId: m.id, personId: m.personId, officialName: m.officialName, displayName: m.displayName, school: m.schoolSnapshot, college: m.collegeSnapshot, major: m.majorSnapshot, grade: m.gradeSnapshot,
        studentNoMasked: m.studentNoCiphertext ? maskStudentNo(decryptAwardSource(m.studentNoCiphertext)) : null, identityState: m.identityState, snapshotSource: m.snapshotSource,
        snapshotSources: Object.fromEntries(["school", "college", "major", "grade"].map(key => [key, (m.snapshotSourcesJson as Record<string, string>)[key] ?? "unknown"])),
        sourceRegistrationId: m.sourceRegistrationId, sourceRevisionNo: m.sourceRevisionNo, sourceMemberKind: m.sourceMemberKind, sourceMemberPosition: m.sourceMemberPosition,
      })),
      advisors: data.advisors.filter(a => a.awardId === award.id).map(a => ({ advisorId: a.id, officialName: a.officialName, displayName: a.displayName, college: a.collegeSnapshot, major: a.majorSnapshot, snapshotSource: a.snapshotSource, sourceRegistrationId: a.sourceRegistrationId, sourceRevisionNo: a.sourceRevisionNo })),
    })),
  }));
}
