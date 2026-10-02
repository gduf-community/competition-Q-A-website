import * as commands from "@/server/repositories/application-commands";
import type { SubmitApplicationInput } from "@/server/repositories/application-commands";
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  or,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { SessionUser } from "@/lib/auth/session";
import { canReadCompetitionApplications, hasGlobalApplicationReadScope } from "@/server/permissions/competition-permissions";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import {
  applications as mockApplications,
  type ApplicationRecord,
} from "@/lib/mock-data";
import {
  competitions,
  registrationAuditLogs,
  registrations,
  registrationTeamMembers,
  users,
} from "@/lib/db/schema";
import { formatAppDateTime } from "@/lib/date-time";
import {
  hashEmailLookup,
  resolveStoredEmail,
  resolveStoredPhone,
  resolveStoredStudentNo,
  resolveSnapshotEmail,
  resolveSnapshotPhone,
  resolveSnapshotStudentNo,
} from "@/lib/security/personal-data";

type RegistrationStatus = ApplicationRecord["status"];
function defaultNoteByStatus(status: RegistrationStatus) {
  if (status === "draft") return "草稿未提交。";
  if (status === "submitted") return "已提交，待审核。";
  if (status === "approved") return "审核已通过。";
  if (status === "rejected") return "审核未通过，请补充后重新提交。";
  if (status === "withdrawn") return "已由申请人撤回。";
  return "已取消。";
}

export type { SubmitApplicationInput } from "@/server/repositories/application-commands";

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

const applicantUser = alias(users, "applicant_user");
const reviewerUser = alias(users, "reviewer_user");

type QueryFilters = {
  applicationId?: string;
  keyword?: string;
  status?: RegistrationStatus;
  competitionId?: string;
  applicantName?: string;
  applicantUserId?: string;
  allowedCompetitionIds?: string[];
};

type QueryApplicationRow = {
  registrationId: string;
  registrationNo: string;
  competitionId: string;
  competitionTitle: string;
  applicantName: string;
  applicantCollege: string | null;
  applicantMajor: string | null;
  applicantGrade: string | null;
  submittedAt: Date | null;
  applyMode: ApplicationRecord["mode"];
  status: ApplicationRecord["status"];
  reviewerName: string | null;
  latestReviewComment: string | null;
};

function mapQueryRowToApplication(
  row: QueryApplicationRow,
  accessRole: "owner" | "team_member" = "owner",
): ApplicationRecord {
  return {
    id: row.registrationNo,
    competitionId: row.competitionId,
    competitionTitle: row.competitionTitle,
    applicantName: row.applicantName,
    college: row.applicantCollege ?? "-",
    major: row.applicantMajor ?? "-",
    grade: row.applicantGrade ?? "-",
    submittedAt: formatAppDateTime(row.submittedAt, "-"),
    /*
    submittedAt: formatAppDateTime(row.submittedAt, "未提交"),
    /*
    submittedAt: formatAppDateTime(row.submittedAt, "鏈彁浜?),
    */
    mode: row.applyMode,
    status: row.status,
    reviewer: row.reviewerName ?? "-",
    /*
    reviewer: row.reviewerName ?? "寰呭垎閰?,
    */
    note: row.latestReviewComment ?? defaultNoteByStatus(row.status),
    accessRole,
    readOnly: accessRole !== "owner",
  };
}

function queryMockApplications(filters: QueryFilters = {}) {
  if (filters.allowedCompetitionIds && filters.allowedCompetitionIds.length === 0) {
    return [];
  }

  const keyword = filters.keyword?.trim().toLowerCase();

  return [...mockApplications]
    .filter((item) => {
      if (filters.applicationId && item.id !== filters.applicationId) return false;
      if (filters.status && item.status !== filters.status) return false;
      if (filters.competitionId && item.competitionId !== filters.competitionId) return false;
      if (filters.applicantName && item.applicantName !== filters.applicantName) return false;
      if (filters.applicantUserId) return false;
      if (
        filters.allowedCompetitionIds &&
        filters.allowedCompetitionIds.length > 0 &&
        !filters.allowedCompetitionIds.includes(item.competitionId)
      ) {
        return false;
      }

      if (!keyword) return true;

      return [item.competitionTitle, item.applicantName, item.college].some((value) =>
        value.toLowerCase().includes(keyword),
      );
    })
    .sort((a, b) => (a.submittedAt < b.submittedAt ? 1 : -1));
}

async function queryApplications(filters: QueryFilters = {}) {
  if (filters.allowedCompetitionIds && filters.allowedCompetitionIds.length === 0) {
    return [];
  }

  if (!isDatabaseConfigured()) {
    return queryMockApplications(filters);
  }

  const db = getDb();
  const conditions: SQL[] = [];

  if (filters.keyword) {
    const keyword = `%${filters.keyword}%`;
    conditions.push(
      or(
        ilike(competitions.title, keyword),
        ilike(applicantUser.name, keyword),
        ilike(applicantUser.college, keyword),
      )!,
    );
  }

  if (filters.status) {
    conditions.push(eq(registrations.status, filters.status));
  }

  if (filters.applicationId) {
    conditions.push(eq(registrations.registrationNo, filters.applicationId));
  }

  if (filters.competitionId) {
    conditions.push(eq(registrations.competitionId, filters.competitionId));
  }

  if (filters.allowedCompetitionIds && filters.allowedCompetitionIds.length > 0) {
    conditions.push(inArray(registrations.competitionId, filters.allowedCompetitionIds));
  }

  if (filters.applicantUserId) {
    conditions.push(eq(registrations.applicantUserId, filters.applicantUserId));
  }

  if (filters.applicantName) {
    conditions.push(eq(applicantUser.name, filters.applicantName));
  }

  const rows = await db
    .select({
      registrationId: registrations.id,
      registrationNo: registrations.registrationNo,
      competitionId: registrations.competitionId,
      competitionTitle: competitions.title,
      applicantName: applicantUser.name,
      applicantCollege: applicantUser.college,
      applicantMajor: applicantUser.major,
      applicantGrade: applicantUser.grade,
      submittedAt: registrations.submittedAt,
      applyMode: registrations.applyMode,
      status: registrations.status,
      reviewerName: reviewerUser.name,
      latestReviewComment: registrations.latestReviewComment,
    })
    .from(registrations)
    .innerJoin(competitions, eq(registrations.competitionId, competitions.id))
    .innerJoin(applicantUser, eq(registrations.applicantUserId, applicantUser.id))
    .leftJoin(reviewerUser, eq(registrations.lastReviewedBy, reviewerUser.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(registrations.updatedAt));

  return rows.map((row) => mapQueryRowToApplication(row, "owner")); /*
    id: row.registrationNo,
    competitionId: row.competitionId,
    competitionTitle: row.competitionTitle,
    applicantName: row.applicantName,
    college: row.applicantCollege ?? "-",
    major: row.applicantMajor ?? "-",
    grade: row.applicantGrade ?? "-",
    submittedAt: formatAppDateTime(row.submittedAt, "未提交"),
    mode: row.applyMode,
    status: row.status,
    reviewer: row.reviewerName ?? "待分配",
    note: row.latestReviewComment ?? defaultNoteByStatus(row.status),
  */
}

function extractAttachmentStorageKeys(payload: Record<string, unknown>) {
  const attachments = payload.attachments;
  if (!Array.isArray(attachments)) {
    return [] as string[];
  }

  return attachments
    .map((item) => {
      if (!item || typeof item !== "object") {
        return null;
      }

      const storageKey = (item as { storageKey?: unknown }).storageKey;
      return typeof storageKey === "string" ? storageKey : null;
    })
    .filter((item): item is string => Boolean(item));
}

function normalizeExportValue(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function extractPlainTextField(source: unknown, key: string) {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return null;
  }

  const value = (source as Record<string, unknown>)[key];
  return typeof value === "string" ? normalizeExportValue(value) : null;
}

function extractTeamName(payload: Record<string, unknown>) {
  const raw = payload.teamName;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

function extractStatement(payload: Record<string, unknown>) {
  const raw = payload.statement;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

function extractSelectedSubTrack(payload: Record<string, unknown>) {
  const raw = payload.selectedSubTrack;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

interface TeamMemberPayload {
  name?: unknown;
}

function extractTeamMemberNames(payload: Record<string, unknown>) {
  const members = payload.teamMembers;
  if (!Array.isArray(members) || members.length === 0) return null;
  return members
    .map((m: TeamMemberPayload) => {
      if (m && typeof m === "object" && typeof m.name === "string") {
        return m.name.trim();
      }
      return null;
    })
    .filter((n): n is string => n !== null && n.length > 0)
    .join("、");
}

export interface ApplicationDetailForReview {
  id: string;
  competitionId: string;
  competitionTitle: string;
  applicantName: string;
  college: string;
  major: string;
  grade: string;
  submittedAt: string;
  mode: ApplicationRecord["mode"];
  status: ApplicationRecord["status"];
  reviewer: string;
  note: string;
  selectedSubTrack: string | null;
  statement: string | null;
  teamName: string | null;
  teamMembers: Array<{
    name: string;
    college: string;
    major: string;
    grade: string;
  }>;
  advisors?: Array<{
    name: string;
    college: string;
    major: string;
  }> | null;
  accessRole?: "owner" | "team_member";
  readOnly?: boolean;
}

export async function getApplicationDetailForReview(
  id: string,
): Promise<ApplicationDetailForReview | undefined> {
  const application = await getApplicationById(id);
  if (!application) return undefined;

  if (!isDatabaseConfigured()) {
    return {
      ...application,
      selectedSubTrack: null,
      statement: null,
      teamName: null,
      teamMembers: [],
    };
  }

  const db = getDb();
  const row = await db.query.registrations.findFirst({
    where: eq(registrations.registrationNo, id),
  });

  if (!row) return undefined;

  const payload = row.payloadJson as Record<string, unknown>;
  const applicantSnapshot = row.applicantSnapshotJson;
  const applicantName =
    extractPlainTextField(applicantSnapshot, "name") ??
    extractPlainTextField(payload, "applicantName") ??
    application.applicantName;
  const college =
    extractPlainTextField(applicantSnapshot, "college") ??
    extractPlainTextField(payload, "college") ??
    normalizeExportValue(application.college) ??
    "-";
  const major =
    extractPlainTextField(applicantSnapshot, "major") ??
    extractPlainTextField(payload, "major") ??
    normalizeExportValue(application.major) ??
    "-";
  const grade =
    extractPlainTextField(applicantSnapshot, "grade") ??
    extractPlainTextField(payload, "grade") ??
    normalizeExportValue(application.grade) ??
    "-";
  const teamMembers = payload.teamMembers;
  const memberList: ApplicationDetailForReview["teamMembers"] =
    application.mode === "team"
      ? [
          {
            name: applicantName,
            college,
            major,
            grade,
          },
        ]
      : [];
  if (Array.isArray(teamMembers)) {
    for (const m of teamMembers) {
      if (m && typeof m === "object") {
        const member = m as Record<string, unknown>;
        memberList.push({
          name: typeof member.name === "string" ? member.name : "",
          college: typeof member.college === "string" ? member.college : "",
          major: typeof member.major === "string" ? member.major : "",
          grade: typeof member.grade === "string" ? member.grade : "",
        });
      }
    }
  }

  const payloadAdvisors = payload.advisors as Array<Record<string, unknown>> | undefined;
  const advisors = Array.isArray(payloadAdvisors)
    ? payloadAdvisors
        .filter((a) => a && typeof a.name === "string")
        .map((a) => ({
          name: a.name as string,
          college: typeof a.college === "string" ? (a.college as string) : "",
          major: typeof a.major === "string" ? (a.major as string) : "",
        }))
    : null;

  return {
    ...application,
    applicantName,
    college,
    major,
    grade,
    selectedSubTrack: extractSelectedSubTrack(payload),
    statement: extractStatement(payload),
    teamName: extractTeamName(payload),
    teamMembers: memberList,
    advisors,
  };
}

export async function canUserDownloadRegistrationAttachment(
  actor: SessionUser,
  storageKey: string,
) {
  if (!actor.id || !isDatabaseConfigured()) {
    return false;
  }

  const db = getDb();
  const rows = await db
    .select({
      payloadJson: registrations.payloadJson,
      applicantUserId: registrations.applicantUserId,
      competitionId: registrations.competitionId,
    })
    .from(registrations)
    .where(hasGlobalApplicationReadScope(actor) ? undefined : or(
      eq(registrations.applicantUserId, actor.id),
      inArray(registrations.competitionId, actor.scopedCompetitionIds),
    ));

  return rows.some((row) =>
    (row.applicantUserId === actor.id || canReadCompetitionApplications(actor, row.competitionId)) &&
    extractAttachmentStorageKeys(row.payloadJson).includes(storageKey),
  );
}

export async function listApplications() {
  return queryApplications();
}

export async function listApplicationsWithFilters(filters: QueryFilters) {
  return queryApplications(filters);
}

export async function listApplicationsByApplicant(applicantName: string) {
  return queryApplications({ applicantName });
}

async function queryApplicationsByTeamMemberEmail(email: string) {
  if (!isDatabaseConfigured()) {
    return [] as ApplicationRecord[];
  }

  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) {
    return [] as ApplicationRecord[];
  }

  const db = getDb();
  const rows = await db
    .select({
      registrationId: registrations.id,
      registrationNo: registrations.registrationNo,
      competitionId: registrations.competitionId,
      competitionTitle: competitions.title,
      applicantName: applicantUser.name,
      applicantCollege: applicantUser.college,
      applicantMajor: applicantUser.major,
      applicantGrade: applicantUser.grade,
      submittedAt: registrations.submittedAt,
      applyMode: registrations.applyMode,
      status: registrations.status,
      reviewerName: reviewerUser.name,
      latestReviewComment: registrations.latestReviewComment,
    })
    .from(registrationTeamMembers)
    .innerJoin(
      registrations,
      eq(registrationTeamMembers.registrationId, registrations.id),
    )
    .innerJoin(competitions, eq(registrations.competitionId, competitions.id))
    .innerJoin(applicantUser, eq(registrations.applicantUserId, applicantUser.id))
    .leftJoin(reviewerUser, eq(registrations.lastReviewedBy, reviewerUser.id))
    .where(
      and(
        eq(registrationTeamMembers.isLeader, false),
        or(
          eq(registrationTeamMembers.emailHash, hashEmailLookup(normalizedEmail)),
          eq(registrationTeamMembers.email, normalizedEmail),
        )!,
      ),
    )
    .orderBy(desc(registrations.updatedAt));

  return rows.map((row) => mapQueryRowToApplication(row, "team_member"));
}

export async function listApplicationsByApplicantUserId(applicantUserId: string) {
  const rows = await queryApplications({ applicantUserId });
  return rows.filter((item) => item.status !== "cancelled");
}

export async function listApplicationsVisibleToUser(input: {
  userId: string;
  email?: string;
}) {
  const [ownedRows, teamMemberRows] = await Promise.all([
    queryApplications({ applicantUserId: input.userId }),
    input.email
      ? queryApplicationsByTeamMemberEmail(input.email)
      : Promise.resolve([] as ApplicationRecord[]),
  ]);

  const visible = new Map<string, ApplicationRecord>();
  for (const item of [...ownedRows, ...teamMemberRows]) {
    if (item.status === "cancelled") {
      continue;
    }
    if (!visible.has(item.id)) {
      visible.set(item.id, item);
    }
  }

  return Array.from(visible.values());
}

async function resolveApplicationAccessRole(input: {
  applicationId: string;
  userId: string;
  email?: string;
}) {
  if (!isDatabaseConfigured()) {
    const application = await getApplicationById(input.applicationId);
    return application?.accessRole === "team_member" ? "team_member" : application
      ? "owner"
      : null;
  }

  const db = getDb();
  const registration = await db.query.registrations.findFirst({
    where: eq(registrations.registrationNo, input.applicationId),
  });
  if (!registration) {
    return null;
  }

  if (registration.applicantUserId === input.userId) {
    return "owner" as const;
  }

  const normalizedEmail = input.email?.trim().toLowerCase();
  if (!normalizedEmail) {
    return null;
  }

  const teamMember = await db.query.registrationTeamMembers.findFirst({
    where: and(
      eq(registrationTeamMembers.registrationId, registration.id),
      eq(registrationTeamMembers.isLeader, false),
      or(
        eq(registrationTeamMembers.emailHash, hashEmailLookup(normalizedEmail)),
        eq(registrationTeamMembers.email, normalizedEmail),
      )!,
    ),
  });

  return teamMember ? ("team_member" as const) : null;
}

export async function getApplicationDetailForUser(input: {
  applicationId: string;
  userId: string;
  email?: string;
}): Promise<ApplicationDetailForReview | undefined> {
  const accessRole = await resolveApplicationAccessRole(input);
  if (!accessRole) {
    return undefined;
  }

  const application = await getApplicationDetailForReview(input.applicationId);
  if (!application) {
    return undefined;
  }

  return {
    ...application,
    accessRole,
    readOnly: accessRole !== "owner",
  };
}

export async function getApplicationById(id: string) {
  const rows = await queryApplications({ applicationId: id });
  return rows[0];
}

export async function listApplicationsForExport(filters: QueryFilters) {
  if (filters.allowedCompetitionIds && filters.allowedCompetitionIds.length === 0) {
    return [] as ApplicationExportRecord[];
  }

  if (!isDatabaseConfigured()) {
    return queryMockApplications(filters).map<ApplicationExportRecord>((item) => ({
      ...item,
      studentNo: null,
      phone: null,
      email: null,
      lastReviewedAt: "-",
      revisionNo: 0,
      selectedSubTrack: null,
      statement: null,
      teamMembers: null,
    }));
  }

  const db = getDb();
  const conditions: SQL[] = [];

  if (filters.keyword) {
    const keyword = `%${filters.keyword}%`;
    conditions.push(
      or(
        ilike(competitions.title, keyword),
        ilike(applicantUser.name, keyword),
        ilike(applicantUser.college, keyword),
      )!,
    );
  }

  if (filters.status) {
    conditions.push(eq(registrations.status, filters.status));
  }

  if (filters.applicationId) {
    conditions.push(eq(registrations.registrationNo, filters.applicationId));
  }

  if (filters.competitionId) {
    conditions.push(eq(registrations.competitionId, filters.competitionId));
  }

  if (filters.allowedCompetitionIds && filters.allowedCompetitionIds.length > 0) {
    conditions.push(inArray(registrations.competitionId, filters.allowedCompetitionIds));
  }

  if (filters.applicantUserId) {
    conditions.push(eq(registrations.applicantUserId, filters.applicantUserId));
  }

  if (filters.applicantName) {
    conditions.push(eq(applicantUser.name, filters.applicantName));
  }

  const rows = await db
    .select({
      registrationNo: registrations.registrationNo,
      competitionId: registrations.competitionId,
      competitionTitle: competitions.title,
      applicantName: applicantUser.name,
      applicantCollege: applicantUser.college,
      applicantMajor: applicantUser.major,
      applicantGrade: applicantUser.grade,
      applicantEmail: applicantUser.email,
      applicantEmailCiphertext: applicantUser.emailCiphertext,
      applicantStudentNo: applicantUser.studentNo,
      applicantStudentNoCiphertext: applicantUser.studentNoCiphertext,
      applicantPhone: applicantUser.phone,
      applicantPhoneCiphertext: applicantUser.phoneCiphertext,
      applicantSnapshotJson: registrations.applicantSnapshotJson,
      submittedAt: registrations.submittedAt,
      lastReviewedAt: registrations.lastReviewedAt,
      applyMode: registrations.applyMode,
      status: registrations.status,
      reviewerName: reviewerUser.name,
      latestReviewComment: registrations.latestReviewComment,
      revisionNo: registrations.revisionNo,
      payloadJson: registrations.payloadJson,
    })
    .from(registrations)
    .innerJoin(competitions, eq(registrations.competitionId, competitions.id))
    .innerJoin(applicantUser, eq(registrations.applicantUserId, applicantUser.id))
    .leftJoin(reviewerUser, eq(registrations.lastReviewedBy, reviewerUser.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(registrations.updatedAt));

  return rows.map<ApplicationExportRecord>((row) => {
    const payload = row.payloadJson as Record<string, unknown>;
    const applicantSnapshot = row.applicantSnapshotJson;
    const applicantName =
      extractPlainTextField(applicantSnapshot, "name") ??
      extractPlainTextField(payload, "applicantName") ??
      row.applicantName;
    const college =
      extractPlainTextField(applicantSnapshot, "college") ??
      extractPlainTextField(payload, "college") ??
      normalizeExportValue(row.applicantCollege) ??
      "-";
    const major =
      extractPlainTextField(applicantSnapshot, "major") ??
      extractPlainTextField(payload, "major") ??
      normalizeExportValue(row.applicantMajor) ??
      "-";
    const grade =
      extractPlainTextField(applicantSnapshot, "grade") ??
      extractPlainTextField(payload, "grade") ??
      normalizeExportValue(row.applicantGrade) ??
      "-";
    const studentNo =
      normalizeExportValue(resolveSnapshotStudentNo(applicantSnapshot)) ??
      normalizeExportValue(
        resolveStoredStudentNo({
          studentNo: row.applicantStudentNo,
          studentNoCiphertext: row.applicantStudentNoCiphertext,
        }),
      );
    const phone =
      normalizeExportValue(resolveSnapshotPhone(applicantSnapshot)) ??
      normalizeExportValue(
        resolveStoredPhone({
          phone: row.applicantPhone,
          phoneCiphertext: row.applicantPhoneCiphertext,
        }),
      );
    const email =
      normalizeExportValue(resolveSnapshotEmail(applicantSnapshot)) ??
      normalizeExportValue(
        resolveStoredEmail({
          email: row.applicantEmail,
          emailCiphertext: row.applicantEmailCiphertext,
        }),
      );

    return {
      id: row.registrationNo,
      competitionId: row.competitionId,
      competitionTitle: row.competitionTitle,
      applicantName,
      studentNo,
      college,
      major,
      grade,
      phone,
      email,
      submittedAt: formatAppDateTime(row.submittedAt, "未提交"),
      lastReviewedAt: formatAppDateTime(row.lastReviewedAt, "-"),
      mode: row.applyMode,
      status: row.status,
      reviewer: row.reviewerName ?? "待分配",
      note: row.latestReviewComment ?? defaultNoteByStatus(row.status),
      revisionNo: row.revisionNo,
      selectedSubTrack: extractSelectedSubTrack(payload),
      statement: extractStatement(payload),
      teamMembers: extractTeamMemberNames(payload),
    };
  });
}

export async function listRegistrationTeamMembersForExport(
  applicationIds: string[],
) {
  if (applicationIds.length === 0 || !isDatabaseConfigured()) {
    return [] as ApplicationTeamMemberExportRecord[];
  }

  const db = getDb();
  const rows = await db
    .select({
      applicationId: registrations.registrationNo,
      competitionId: registrations.competitionId,
      competitionTitle: competitions.title,
      payloadJson: registrations.payloadJson,
      isLeader: registrationTeamMembers.isLeader,
      memberRole: registrationTeamMembers.memberRole,
      name: registrationTeamMembers.name,
      studentNo: registrationTeamMembers.studentNo,
      studentNoCiphertext: registrationTeamMembers.studentNoCiphertext,
      phone: registrationTeamMembers.phone,
      phoneCiphertext: registrationTeamMembers.phoneCiphertext,
      email: registrationTeamMembers.email,
      emailCiphertext: registrationTeamMembers.emailCiphertext,
      college: registrationTeamMembers.college,
      major: registrationTeamMembers.major,
      grade: registrationTeamMembers.grade,
      memberPayloadJson: registrationTeamMembers.memberPayloadJson,
      sortOrder: registrationTeamMembers.sortOrder,
    })
    .from(registrationTeamMembers)
    .innerJoin(registrations, eq(registrationTeamMembers.registrationId, registrations.id))
    .innerJoin(competitions, eq(registrations.competitionId, competitions.id))
    .where(inArray(registrations.registrationNo, applicationIds))
    .orderBy(asc(registrations.registrationNo), asc(registrationTeamMembers.sortOrder));

  return rows.map<ApplicationTeamMemberExportRecord>((row) => {
    const memberSnapshot = row.memberPayloadJson;
    const teamName = extractTeamName(row.payloadJson);

    return {
      applicationId: row.applicationId,
      competitionId: row.competitionId,
      competitionTitle: row.competitionTitle,
      teamNameOrLeader: teamName ?? row.name,
      isLeader: row.isLeader,
      memberRole: row.memberRole,
      name: row.name,
      studentNo:
        normalizeExportValue(resolveSnapshotStudentNo(memberSnapshot)) ??
        normalizeExportValue(
          resolveStoredStudentNo({
            studentNo: row.studentNo,
            studentNoCiphertext: row.studentNoCiphertext,
          }),
        ),
      phone:
        normalizeExportValue(resolveSnapshotPhone(memberSnapshot)) ??
        normalizeExportValue(
          resolveStoredPhone({
            phone: row.phone,
            phoneCiphertext: row.phoneCiphertext,
          }),
        ),
      email:
        normalizeExportValue(resolveSnapshotEmail(memberSnapshot)) ??
        normalizeExportValue(
          resolveStoredEmail({
            email: row.email,
            emailCiphertext: row.emailCiphertext,
          }),
        ),
      college: row.college,
      major: row.major,
      grade: row.grade,
    };
  });
}

export interface ApplicationForEdit {
  id: string;
  competitionId: string;
  competitionTitle: string;
  applicantName: string;
  studentNo: string | null;
  college: string;
  major: string;
  grade: string;
  phone: string | null;
  email: string | null;
  selectedSubTrack: string | null;
  statement: string | null;
  teamName: string | null;
  mode: ApplicationRecord["mode"];
  status: ApplicationRecord["status"];
  teamMembers: Array<{
    name: string;
    studentId: string | null;
    college: string | null;
    major: string | null;
    grade: string | null;
    phone: string | null;
    email: string | null;
  }>;
  advisors?: Array<{
    name: string;
    college: string;
    major: string;
    phone: string | null;
    email: string | null;
  }> | null;
}

export async function getApplicationForEdit(
  id: string,
  applicantUserId: string,
): Promise<ApplicationForEdit | undefined> {
  if (!isDatabaseConfigured()) return undefined;

  const db = getDb();
  const row = await db
    .select({
      registration: registrations,
      competitionTitle: competitions.title,
      applicant: {
        name: users.name,
        college: users.college,
        major: users.major,
        grade: users.grade,
        studentNo: users.studentNo,
        studentNoCiphertext: users.studentNoCiphertext,
        email: users.email,
        emailCiphertext: users.emailCiphertext,
        phone: users.phone,
        phoneCiphertext: users.phoneCiphertext,
      },
    })
    .from(registrations)
    .innerJoin(competitions, eq(registrations.competitionId, competitions.id))
    .innerJoin(users, eq(registrations.applicantUserId, users.id))
    .where(
      and(
        eq(registrations.registrationNo, id),
        eq(registrations.applicantUserId, applicantUserId),
      ),
    )
    .limit(1);

  if (row.length === 0) return undefined;

  const r = row[0];
  const reg = r.registration;
  const payload = reg.payloadJson as Record<string, unknown>;
  const teamMembersPayload = payload.teamMembers as Array<Record<string, unknown>> | undefined;
  const applicantSnapshot = reg.applicantSnapshotJson as Record<string, unknown> | undefined;
  const applicantName =
    extractPlainTextField(applicantSnapshot, "name") ??
    extractPlainTextField(payload, "applicantName") ??
    r.applicant.name;
  const college =
    extractPlainTextField(applicantSnapshot, "college") ??
    extractPlainTextField(payload, "college") ??
    normalizeExportValue(r.applicant.college) ??
    "";
  const major =
    extractPlainTextField(applicantSnapshot, "major") ??
    extractPlainTextField(payload, "major") ??
    normalizeExportValue(r.applicant.major) ??
    "";
  const grade =
    extractPlainTextField(applicantSnapshot, "grade") ??
    extractPlainTextField(payload, "grade") ??
    normalizeExportValue(r.applicant.grade) ??
    "";

  const email =
    resolveSnapshotEmail(applicantSnapshot) ??
    resolveStoredEmail({
      email: r.applicant.email,
      emailCiphertext: r.applicant.emailCiphertext,
    });
  const studentNo =
    resolveSnapshotStudentNo(applicantSnapshot) ??
    resolveStoredStudentNo({
      studentNo: r.applicant.studentNo,
      studentNoCiphertext: r.applicant.studentNoCiphertext,
    });
  const phone =
    resolveSnapshotPhone(applicantSnapshot) ??
    resolveStoredPhone({
      phone: r.applicant.phone,
      phoneCiphertext: r.applicant.phoneCiphertext,
    });

  // Get team members from registration_team_members table for decrypted data
  const teamMembersFromDb = await db
    .select()
    .from(registrationTeamMembers)
    .where(
      and(
        eq(registrationTeamMembers.registrationId, reg.id),
        eq(registrationTeamMembers.isLeader, false),
      ),
    )
    .orderBy(asc(registrationTeamMembers.sortOrder));

  // Build team member list, preferring payload data for public fields and DB for private fields
  const teamMembers: ApplicationForEdit["teamMembers"] = [];
  const payloadMembers = Array.isArray(teamMembersPayload) ? teamMembersPayload : [];

  for (const payloadMember of payloadMembers) {
    const storedMember = teamMembersFromDb.find(
      (m) => m.name === payloadMember.name,
    );
    teamMembers.push({
      name: (payloadMember.name as string) ?? "",
      studentId:
        resolveStoredStudentNo({
          studentNo: storedMember?.studentNo,
          studentNoCiphertext: storedMember?.studentNoCiphertext,
        }) ?? null,
      college: (payloadMember.college as string) ?? null,
      major: (payloadMember.major as string) ?? null,
      grade: (payloadMember.grade as string) ?? null,
      phone:
        resolveStoredPhone({
          phone: storedMember?.phone,
          phoneCiphertext: storedMember?.phoneCiphertext,
        }) ?? null,
      email:
        resolveStoredEmail({
          email: storedMember?.email,
          emailCiphertext: storedMember?.emailCiphertext,
        }) ?? null,
    });
  }

  // Get advisors from registration_team_members table
  const advisorRows = await db
    .select()
    .from(registrationTeamMembers)
    .where(
      and(
        eq(registrationTeamMembers.registrationId, reg.id),
        eq(registrationTeamMembers.memberRole, "advisor"),
      ),
    )
    .orderBy(asc(registrationTeamMembers.sortOrder));

  const advisors = advisorRows.map((row) => ({
    name: row.name,
    college: row.college ?? "",
    major: row.major ?? "",
    phone:
      resolveStoredPhone({
        phone: row.phone,
        phoneCiphertext: row.phoneCiphertext,
      }) ?? null,
    email:
      resolveStoredEmail({
        email: row.email,
        emailCiphertext: row.emailCiphertext,
      }) ?? null,
  }));

  return {
    id: reg.registrationNo,
    competitionId: reg.competitionId,
    competitionTitle: r.competitionTitle,
    applicantName,
    studentNo,
    college,
    major,
    grade,
    phone,
    email,
    selectedSubTrack: extractSelectedSubTrack(payload),
    statement: extractStatement(payload),
    teamName: extractTeamName(payload),
    mode: reg.applyMode,
    status: reg.status,
    teamMembers,
    advisors,
  };
}

export async function listRegistrationAuditLogsByApplicationIds(
  applicationIds: string[],
) {
  if (!isDatabaseConfigured()) {
    return [];
  }

  if (applicationIds.length === 0) {
    return [];
  }

  const db = getDb();
  const registrationRows = await db
    .select({
      id: registrations.id,
      registrationNo: registrations.registrationNo,
    })
    .from(registrations)
    .where(inArray(registrations.registrationNo, applicationIds));

  if (registrationRows.length === 0) {
    return [];
  }

  const mapByRegistrationId = new Map(
    registrationRows.map((row) => [row.id, row.registrationNo]),
  );

  const reviewerAlias = alias(users, "audit_operator");
  const logs = await db
    .select({
      registrationId: registrationAuditLogs.registrationId,
      fromStatus: registrationAuditLogs.fromStatus,
      toStatus: registrationAuditLogs.toStatus,
      action: registrationAuditLogs.action,
      comment: registrationAuditLogs.comment,
      createdAt: registrationAuditLogs.createdAt,
      operatorName: reviewerAlias.name,
    })
    .from(registrationAuditLogs)
    .leftJoin(
      reviewerAlias,
      eq(registrationAuditLogs.operatorUserId, reviewerAlias.id),
    )
    .where(inArray(registrationAuditLogs.registrationId, [...mapByRegistrationId.keys()]))
    .orderBy(asc(registrationAuditLogs.createdAt));

  return logs.map((item) => ({
    applicationId: mapByRegistrationId.get(item.registrationId) ?? "",
    fromStatus: item.fromStatus,
    toStatus: item.toStatus,
    action: item.action,
    comment: item.comment,
    createdAt: formatAppDateTime(item.createdAt),
    operatorName: item.operatorName ?? "系统",
  }));
}

// Temporary write adapters for existing consumers. Commands commit before reading DTOs.
async function readCommittedApplication(id: string, message: string) {
  const latest = await getApplicationById(id);
  if (!latest) throw new Error(message);
  return latest;
}

export async function submitApplication(input: SubmitApplicationInput) {
  return readCommittedApplication(await commands.submitApplication(input), "报名已提交，但读取最新记录失败。");
}
export async function updateApplication(id: string, input: SubmitApplicationInput) {
  return readCommittedApplication(await commands.updateApplication(id, input), "报名已更新，但读取最新记录失败。");
}
export async function withdrawApplicationByApplicant(input: Parameters<typeof commands.withdrawApplicationByApplicant>[0]) {
  return readCommittedApplication(await commands.withdrawApplicationByApplicant(input), "报名已撤回，但读取最新记录失败。");
}
export async function cancelApplicationByApplicant(input: Parameters<typeof commands.cancelApplicationByApplicant>[0]) {
  return readCommittedApplication(await commands.cancelApplicationByApplicant(input), "报名已删除，但读取最新记录失败。");
}
function legacyReviewAction(toStatus: RegistrationStatus): commands.ReviewApplicationCommandInput["action"] {
  if (toStatus === "approved") return "approve";
  if (toStatus === "rejected") return "reject";
  if (toStatus === "withdrawn") return "withdraw";
  if (toStatus === "cancelled") return "cancel";
  throw new Error("管理员不允许执行该报名状态转换。");
}
export async function reviewApplication(id: string, toStatus: RegistrationStatus,
  operator: commands.ReviewApplicationCommandInput["operator"], comment: string) {
  return readCommittedApplication(await commands.reviewApplication({ id, action: legacyReviewAction(toStatus), operator, comment }), "审核已完成，但读取更新后的记录失败。");
}
export async function bulkReviewApplications(input: { ids: string[]; toStatus: RegistrationStatus;
  operator: commands.ReviewApplicationCommandInput["operator"]; comment: string }) {
  return commands.bulkReviewApplications({ ids: input.ids, action: legacyReviewAction(input.toStatus), operator: input.operator, comment: input.comment });
}
