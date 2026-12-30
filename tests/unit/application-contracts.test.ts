import assert from "node:assert/strict";
import { test } from "node:test";
import { applicationRequestSchema, verifiedTeamApplicationFieldsSchema, applicationFieldsSchema, applicationTeamMemberSchema, applicationSubmissionSchema, type ApplicationSubmission } from "@/lib/contracts/applications";
import { assertCanReviewApplications, canReadCompetitionApplications } from "@/server/permissions/competition-permissions";
import { assertCanModerateQA } from "@/server/permissions/qa-permissions";
import { canAccessDashboard, canReadPrivateUserUploads } from "@/lib/auth/authorization";
import { assertApplicationInputForCompetition, assertRegistrationTransition, REGISTRATION_TRANSITIONS, RegistrationInputError } from "@/lib/registration-policy";
import type { ApplicationStatus } from "@/lib/types";
import { assertCanReadRegistrationPII, assertCanExportRegistrationPII, getRegistrationDataScope } from "@/server/permissions/registration-data-permissions";
import type { RegistrationDataGrant } from "@/lib/auth/session";
import { getSessionCapabilities } from "@/lib/auth/session-capabilities";

test("registration PII uses raw, current capability/scope pairs and deny-by-default", () => {
  const grant = (role: string, scopeType = "global", competitionId: string | null = null): RegistrationDataGrant =>
    ({ id: role, role, scopeType, competitionId, clubSlug: null, expiresAt: null, revokedAt: null });
  const actor = (grants: RegistrationDataGrant[]) => ({ id: "actor", source: "authjs" as const, registrationGrants: grants });
  for (const role of ["super_admin", "business_admin"]) {
    assert.equal(assertCanExportRegistrationPII(actor([grant(role)]), "A").id, role);
    assert.equal(assertCanReadRegistrationPII(actor([grant(role)]), "B").id, role);
  }
  for (const role of ["analytics_viewer", "security_admin", "supervisor", "student_user", "content_editor", "club_admin", "temporary_admin"]) {
    for (const competitionId of [undefined, "A", "B"]) {
      assert.throws(() => assertCanReadRegistrationPII(actor([grant(role)]), competitionId));
      assert.throws(() => assertCanExportRegistrationPII(actor([grant(role)]), competitionId));
    }
    assert.equal(getSessionCapabilities(role as Parameters<typeof getSessionCapabilities>[0]).canExportRegistrationPII, false);
  }
  for (const global of ["analytics_viewer", "security_admin", "supervisor", "temporary_admin"]) {
    const scoped = actor([grant(global), grant("competition_admin", "competition", "A")]);
    assert.deepEqual(getRegistrationDataScope(scoped).allowedCompetitionIds, ["A"]);
    assert.doesNotThrow(() => assertCanExportRegistrationPII(scoped, "A"));
    assert.throws(() => assertCanExportRegistrationPII(scoped, "B"));
    assert.throws(() => assertCanExportRegistrationPII(scoped));
  }
  assert.doesNotThrow(() => assertCanExportRegistrationPII(actor([grant("business_admin"), grant("analytics_viewer")]), "B"));
  const scopedBusiness = actor([grant("business_admin", "competition", "A")]);
  const capabilities = getSessionCapabilities({ ...scopedBusiness, role: "student_user" });
  assert.equal(capabilities.canReadRegistrationPII, true);
  assert.equal(capabilities.canExportRegistrationPII, true);
  assert.equal(capabilities.canAccessDashboard, true);
  assert.equal(capabilities.canReadBusinessManagement, false);
  assert.equal(capabilities.canManageCompetitions, false);
  assert.deepEqual(capabilities.officialAwardsCompetitionIds, ["A"]);
  assert.equal(getSessionCapabilities({ ...actor([grant("content_editor")]), role: "business_admin" }).canReadRegistrationPII, false);
  const teacher = grant("teacher_user");
  assert.deepEqual(getRegistrationDataScope(actor([teacher, grant("super_admin")])).grants, []);
  assert.equal(getRegistrationDataScope(actor([{ ...teacher, revokedAt: new Date() }, grant("super_admin")])).grants.length, 1);
  assert.equal(getRegistrationDataScope(actor([{ ...teacher, expiresAt: new Date(0) }, grant("super_admin")])).grants.length, 1);
  assert.doesNotThrow(() => assertCanExportRegistrationPII(scopedBusiness, "A"));
  assert.throws(() => assertCanExportRegistrationPII(scopedBusiness, "B"));
  const now = new Date();
  for (const invalid of [
    { ...grant("super_admin"), revokedAt: now },
    { ...grant("super_admin"), expiresAt: now },
    grant("competition_admin"), grant("super_admin", "competition", "A"),
    { ...grant("super_admin"), clubSlug: "club" },
  ]) assert.deepEqual(getRegistrationDataScope(actor([invalid]), now).allowedCompetitionIds, []);
  assert.throws(() => assertCanExportRegistrationPII({ id: "actor", source: "env_fallback", registrationGrants: [grant("super_admin")] }, "A"));
  assert.deepEqual(getRegistrationDataScope(actor([])).allowedCompetitionIds, []);
});

const fields = { applicantName: "学生", studentId: "202600001", college: "金融学院", major: "金融学", grade: "2026", phone: "13800000000", email: "student@example.invalid" };
const advisor = { name: "老师", college: "金融学院", major: "金融学", phone: "13800000001", email: "teacher@example.invalid" };

test("competition policy exposes safe typed failures for both submission and resubmission", () => {
  const competition = { registrationMode: "individual", minTeamSize: 1, maxTeamSize: 1, maxAdvisors: 1, advisorsRequired: true, subTracksJson: [] };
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

test("manual team registration enforces the configured minimum including the captain", () => {
  const competition = { registrationMode: "team", minTeamSize: 1, maxTeamSize: 3, maxAdvisors: 1, advisorsRequired: false, subTracksJson: [] };
  const input = applicationSubmissionSchema.parse({ ...fields, mode: "team", competitionId: "competition", teamName: "合成队伍" });
  assert.doesNotThrow(() => assertApplicationInputForCompetition(competition, input));
  for (const minTeamSize of [null, 2, 3]) {
    assert.throws(() => assertApplicationInputForCompetition({ ...competition, minTeamSize }, input), /团队报名至少填写/);
  }
  const member = applicationTeamMemberSchema.parse({ ...fields, name: "队员", studentId: "202600002" });
  const pair = { ...input, teamMembers: [member] };
  assert.doesNotThrow(() => assertApplicationInputForCompetition({ ...competition, minTeamSize: 2 }, pair));
  assert.throws(() => assertApplicationInputForCompetition({ ...competition, minTeamSize: 3 }, pair), /至少填写 2 名队员/);
  assert.throws(() => assertApplicationInputForCompetition({ ...competition, maxTeamSize: 1 }, pair), /不能超过 1 人/);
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

test("registration transitions match every status pair and are deeply frozen", () => {
  const expected = {
    draft: ["submitted", "cancelled"],
    submitted: ["approved", "rejected", "withdrawn", "cancelled"],
    approved: ["withdrawn", "cancelled"],
    rejected: ["submitted", "withdrawn", "cancelled"],
    withdrawn: ["submitted", "cancelled"],
    cancelled: [],
  } as const satisfies Record<ApplicationStatus, readonly ApplicationStatus[]>;
  const transitions: typeof expected = REGISTRATION_TRANSITIONS;
  assert.ok(Object.isFrozen(transitions));

  const statuses = Object.keys(expected) as ApplicationStatus[];
  for (const from of statuses) {
    assert.ok(Object.isFrozen(transitions[from]));
    assert.equal(Reflect.set(transitions, from, ["draft"]), false);
    assert.throws(() => Array.prototype.push.call(transitions[from], "draft"), TypeError);

    const allowed: readonly ApplicationStatus[] = expected[from];
    for (const to of statuses) {
      if (allowed.includes(to)) {
        assert.doesNotThrow(() => assertRegistrationTransition(from, to));
      } else {
        assert.throws(() => assertRegistrationTransition(from, to), {
          message: `非法状态流转: ${from} -> ${to}`,
        });
      }
    }
  }
  assert.deepEqual(transitions, expected);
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


test("student numbers accept exactly nine ASCII letters/digits without whitespace normalization", () => {
  for (const studentId of ["123456789", "AbCdEfGhI", "Ab123xy09"]) {
    assert.equal(applicationFieldsSchema.safeParse({ ...fields, studentId }).success, true);
    assert.equal(applicationTeamMemberSchema.safeParse({ ...fields, name: "队员", studentId }).success, true);
  }
  for (const studentId of ["12345678", "1234567890", "1234 6789", " 123456789", "123456789 ", "12345678!", "１２３４５６７８９", "123456789\n", ""]) {
    assert.equal(applicationFieldsSchema.safeParse({ ...fields, studentId }).success, false, JSON.stringify(studentId));
    assert.equal(applicationTeamMemberSchema.safeParse({ ...fields, name: "队员", studentId }).success, false);
  }
});


test("verified team requests accept only team identity references and reject client member data", () => {
  const request = { teamId: "11111111-1111-4111-8111-111111111111", expectedTeamVersion: 2,
    competitionId: "22222222-2222-4222-8222-222222222222", mode: "team", selectedSubTrack: "A", statement: "报名说明", advisors: [advisor] };
  assert.deepEqual(applicationRequestSchema.parse(request), request);
  for (const field of ["applicantName", "studentId", "college", "major", "grade", "phone", "email", "teamName", "teamMembers"]) {
    assert.equal(applicationRequestSchema.safeParse({ ...request, [field]: field === "teamMembers" ? [] : "伪造" }).success, false, field);
  }
  for (const change of [{ expectedTeamVersion: 0 }, { expectedTeamVersion: 1.5 }, { mode: "individual" }, { teamId: "bad" }])
    assert.equal(applicationRequestSchema.safeParse({ ...request, ...change }).success, false);
  assert.equal(verifiedTeamApplicationFieldsSchema.safeParse({ teamId: request.teamId, expectedTeamVersion: 2, teamMembers: [] }).success, false);
  assert.equal(applicationRequestSchema.safeParse({ ...fields, competitionId: "legacy", mode: "individual" }).success, true);
});
