import { z } from "zod";
import {
  applicationFieldsSchema,
  applicationTeamMemberSchema,
} from "@/lib/contracts/applications";
import type { Competition } from "@/lib/types";
const applicationSchema = applicationFieldsSchema.extend({
  teamMembers: applicationFieldsSchema.shape.teamMembers.unwrap(),
  advisors: applicationFieldsSchema.shape.advisors.unwrap(),
});

export function createApplicationSchema(
  advisorsRequired: boolean,
  subTrackRequired: boolean,
  teamMembersRequired: boolean,
  maxAdvisors: number,
) {
  return applicationSchema
    .extend({
      advisors: advisorsRequired
        ? applicationSchema.shape.advisors
            .min(1, "本比赛要求至少填写一位指导老师信息")
            .max(maxAdvisors, `指导老师最多 ${maxAdvisors} 人`)
        : applicationSchema.shape.advisors.max(
            maxAdvisors,
            `指导老师最多 ${maxAdvisors} 人`,
          ),
    })
    .superRefine((value, ctx) => {
      if (subTrackRequired && !value.selectedSubTrack) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["selectedSubTrack"],
          message: "请选择子赛道",
        });
      }

      if (teamMembersRequired && !value.teamName) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["teamName"],
          message: "团队报名必须填写团队名称",
        });
      }

      if (teamMembersRequired && value.teamMembers.length < 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["teamMembers"],
          message: "团队报名至少填写 1 名队员信息",
        });
      }
    });
}

export type TeamMemberValues = z.infer<typeof applicationTeamMemberSchema>;
export type ApplicationValues = z.infer<typeof applicationSchema>;

export interface ApplicationFormProps {
  competition: Competition;
  registrationId?: string;
  initialData?: ApplicationValues;
}

interface ApplicationDraft {
  applicantName?: string;
  studentId?: string;
  college?: string;
  major?: string;
  grade?: string;
  phone?: string;
  email?: string;
  selectedSubTrack?: string;
  statement?: string;
  teamName?: string;
  teamMembers?: Array<{
    name: string;
    studentId: string;
    college: string;
    major: string;
    grade: string;
    phone: string;
    email: string;
  }>;
  advisors?: Array<{
    name: string;
    college: string;
    major: string;
    phone: string;
    email: string;
  }>;
  savedAt?: number;
}

// One complete RHF value replaces both scalar and array state, including empty arrays.
export function draftValues(
  draft: ApplicationDraft,
  isTeamMode: boolean,
  subTracks: string[],
): ApplicationValues {
  if (!draft || typeof draft !== "object" || Array.isArray(draft))
    throw new Error("Invalid draft");
  const scalarFields = [
    "applicantName",
    "studentId",
    "college",
    "major",
    "grade",
    "phone",
    "email",
    "selectedSubTrack",
    "statement",
    "teamName",
  ] as const;
  for (const field of scalarFields)
    if (draft[field] !== undefined && typeof draft[field] !== "string")
      throw new Error("Invalid draft field");
  for (const [entries, fields] of [
    [
      draft.teamMembers,
      ["name", "studentId", "college", "major", "grade", "phone", "email"],
    ],
    [draft.advisors, ["name", "college", "major", "phone", "email"]],
  ] as const) {
    if (
      entries !== undefined &&
      (!Array.isArray(entries) ||
        entries.some(
          (entry) =>
            !entry ||
            fields.some(
              (field) =>
                typeof (entry as Record<string, unknown>)[field] !== "string",
            ),
        ))
    )
      throw new Error("Invalid draft array");
  }
  return {
    applicantName: draft.applicantName ?? "",
    studentId: draft.studentId ?? "",
    college: draft.college ?? "",
    major: draft.major ?? "",
    grade: draft.grade ?? "",
    phone: draft.phone ?? "",
    email: draft.email ?? "",
    statement: draft.statement ?? "",
    selectedSubTrack: subTracks.includes(draft.selectedSubTrack ?? "")
      ? (draft.selectedSubTrack ?? "")
      : "",
    teamName: isTeamMode ? (draft.teamName ?? "") : "",
    teamMembers:
      isTeamMode && Array.isArray(draft.teamMembers) ? draft.teamMembers : [],
    advisors: Array.isArray(draft.advisors) ? draft.advisors : [],
  };
}

export function createEmptyTeamMember(): TeamMemberValues {
  return {
    name: "",
    studentId: "",
    college: "",
    major: "",
    grade: "",
    phone: "",
    email: "",
  };
}

export function createDefaultApplicationValues(): ApplicationValues {
  return {
    applicantName: "",
    studentId: "",
    college: "",
    major: "",
    grade: "",
    phone: "",
    email: "",
    selectedSubTrack: "",
    teamName: "",
    statement: "",
    teamMembers: [],
    advisors: [],
  };
}
export function buildApplicationSubmission(
  competition: Competition,
  values: ApplicationValues,
  registrationId?: string,
  initialSelectedSubTrack = "",
) {
  const isTeamMode = competition.registrationMode === "team",
    isEditMode = !!registrationId;
  const normalizedSelectedSubTrack = values.selectedSubTrack?.trim() ?? "";
  const selectedSubTrack = competition.subTracks.includes(
    normalizedSelectedSubTrack,
  )
    ? normalizedSelectedSubTrack
    : undefined;
  const shouldCreateNewRegistration =
    isEditMode && (selectedSubTrack ?? "") !== initialSelectedSubTrack;
  const url = shouldCreateNewRegistration
    ? "/api/applications"
    : isEditMode
      ? `/api/applications/${registrationId}`
      : "/api/applications";
  const method = shouldCreateNewRegistration
    ? "POST"
    : isEditMode
      ? "PUT"
      : "POST";

  return {
    url,
    method,
    shouldCreateNewRegistration,
    body: {
      competitionId: competition.id,
      competitionTitle: competition.title,
      applicantName: values.applicantName,
      studentId: values.studentId,
      college: values.college,
      major: values.major,
      grade: values.grade,
      phone: values.phone,
      email: values.email,
      selectedSubTrack,
      statement: values.statement,
      teamName: isTeamMode ? (values.teamName?.trim() ?? "") : undefined,
      teamMembers: isTeamMode ? values.teamMembers : [],
      advisors: values.advisors.length > 0 ? values.advisors : [],
      mode: competition.registrationMode,
    },
  };
}
