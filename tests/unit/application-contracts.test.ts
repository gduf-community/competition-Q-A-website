import assert from "node:assert/strict";
import { test } from "node:test";
import { applicationFieldsSchema, applicationSubmissionSchema, type ApplicationSubmission } from "@/lib/contracts/applications";
import { assertCanReviewApplications, canReadCompetitionApplications } from "@/server/permissions/competition-permissions";
import { assertCanModerateQA } from "@/server/permissions/qa-permissions";
import { canAccessDashboard, canReadPrivateUserUploads } from "@/lib/auth/authorization";
import { assertApplicationInputForCompetition, RegistrationInputError } from "@/lib/registration-policy";

const fields = { applicantName: "学生", studentId: "20260001", college: "金融学院", major: "金融学", grade: "2026", phone: "13800000000", email: "student@example.invalid" };
const advisor = { name: "老师", college: "金融学院", major: "金融学", phone: "13800000001", email: "teacher@example.invalid" };

test("competition policy exposes safe typed failures for both submission and resubmission", () => {
  const competition = { registrationMode: "individual", maxTeamSize: 1, maxAdvisors: 1, advisorsRequired: true, subTracksJson: [] };
  const input = applicationSubmissionSchema.parse({ ...fields, competitionId: "competition", mode: "individual", advisors: [advisor] });
  const cases: Array<[Partial<ApplicationSubmission>, string]> = [
    [{ advisors: [advisor, advisor] }, "指导老师人数不能超过 1 人。"],
    [{ advisors: [] }, "本比赛要求必须填写至少一位指导老师信息。"],
    [{ mode: "team" as const }, "报名模式与比赛配置不一致。"],
  ];
  for (const [changes, message] of cases) {
    assert.throws(() => assertApplicationInputForCompetition(competition, { ...input, ...changes }),
      (error: unknown) => error instanceof RegistrationInputError && error.message === message);
  }
});

test("shared contract strips supplied identity and authorization while preserving advisors", () => {
  const parsed = applicationSubmissionSchema.parse({ ...fields, competitionId: "competition", mode: "individual", advisors: [advisor], applicantUserId: "forged", roles: ["super_admin"], status: "approved" });
  assert.deepEqual(parsed.advisors, [advisor]);
  assert.equal("applicantUserId" in parsed, false);
  assert.equal("roles" in parsed, false);
  assert.equal("status" in parsed, false);
  assert.equal("competitionId" in applicationFieldsSchema.parse({ ...fields, competitionId: "forged" }), false);
});

test("every submission path shares whitespace, team and array limits", () => {
  const parsed = applicationSubmissionSchema.parse({ ...fields, applicantName: " 学生 ", competitionId: "competition", mode: "individual" });
  assert.equal(parsed.applicantName, "学生");
  for (const input of [
    { mode: "team" }, { mode: "team", teamName: "   " },
    { mode: "individual", teamMembers: [{ ...fields, name: "队员" }] },
    { mode: "individual", advisors: Array(6).fill(advisor) },
    { mode: "team", teamName: "队伍", teamMembers: Array(31).fill({ ...fields, name: "队员" }) },
    { mode: "individual", selectedSubTrack: "x".repeat(121) },
  ]) assert.equal(applicationSubmissionSchema.safeParse({ ...fields, competitionId: "competition", ...input }).success, false);
});

test("secondary competition roles grant only their actual scope in both business domains", () => {
  const actor = { role: "student_user" as const, roles: ["student_user", "competition_admin"] as const, scopedCompetitionIds: ["A"] };
  const mutableActor = { ...actor, roles: [...actor.roles] };
  for (const authorize of [assertCanReviewApplications, assertCanModerateQA]) {
    assert.doesNotThrow(() => authorize(mutableActor, "A"));
    assert.throws(() => authorize(mutableActor, "B"));
  }
  assert.doesNotThrow(() => assertCanReviewApplications({ role: "student_user", roles: ["student_user", "business_admin"] }, "B"));
});

test("dashboard entry does not confer registration attachment visibility", () => {
  for (const role of ["analytics_viewer", "security_admin"] as const) {
    assert.equal(canAccessDashboard(role), true);
    assert.equal(canReadCompetitionApplications({ role }, "A"), false);
  }
  assert.equal(canReadCompetitionApplications({ role: "competition_admin", scopedCompetitionIds: ["A"] }, "A"), true);
  assert.equal(canReadCompetitionApplications({ role: "competition_admin", scopedCompetitionIds: ["A"] }, "B"), false);
  assert.equal(canReadPrivateUserUploads({ role: "student_user", roles: ["club_admin"] }), false);
  assert.throws(() => assertCanReviewApplications({ role: "supervisor" }, "A"));
});

test("active registration and track normalization have one pure policy", async () => {
  const { ACTIVE_REGISTRATION_STATUSES, isActiveRegistration, normalizeSelectedSubTrackKey } = await import("@/lib/registration-policy");
  assert.deepEqual(ACTIVE_REGISTRATION_STATUSES, ["draft", "submitted", "approved", "rejected"]);
  assert.ok(Object.isFrozen(ACTIVE_REGISTRATION_STATUSES));
  assert.equal(isActiveRegistration("withdrawn"), false);
  assert.equal(isActiveRegistration("cancelled"), false);
  for (const value of [undefined, null, "", "  "]) assert.equal(normalizeSelectedSubTrackKey(value), "");
  assert.equal(normalizeSelectedSubTrackKey("  赛道 A  "), "赛道 A");
  assert.equal(normalizeSelectedSubTrackKey("A"), "A");
  assert.equal(normalizeSelectedSubTrackKey("a"), "a");
});

test("export mapping preserves legacy nulls, whitespace and member order", async () => {
  const { normalizeExportValue, extractPlainTextField, extractTeamName, extractStatement, extractSelectedSubTrack, extractTeamMemberNames } = await import("@/lib/application-export");
  for (const value of [undefined, null, "", "  "]) assert.equal(normalizeExportValue(value), null);
  assert.equal(extractPlainTextField({ name: "  历史姓名  " }, "name"), "历史姓名");
  for (const source of [null, [], "name", { name: 1 }]) assert.equal(extractPlainTextField(source, "name"), null);
  assert.equal(extractTeamName({ teamName: " 队伍 A " }), "队伍 A");
  assert.equal(extractStatement({ statement: "  " }), null);
  assert.equal(extractSelectedSubTrack({ selectedSubTrack: " A " }), "A");
  assert.equal(extractTeamMemberNames({ teamMembers: [{ name: " 甲 " }, null, { name: 3 }, { name: " " }, { name: "乙" }] }), "甲、乙");
  assert.equal(extractTeamMemberNames({ teamMembers: [] }), null);
});
