import assert from "node:assert/strict";
import { test } from "node:test";
import { participationMetricVersion } from "@/lib/admin/participation-types";
import { inParticipationCohort, participationIdentityKey, participationRate, participationStatusScope } from "@/lib/admin/participation-metrics";

test("v1 distinguishes current, approved, explicit and ever-submitted evidence scopes", () => {
  assert.equal(participationMetricVersion, "competition-participation-v1");
  assert.deepEqual(participationStatusScope("current-effective"), ["submitted", "approved"]);
  assert.deepEqual(participationStatusScope("approved"), ["approved"]);
  assert.ok(participationStatusScope("ever-submitted").includes("withdrawn"));
  assert.deepEqual(participationStatusScope("record", ["rejected", "rejected"]), ["rejected"]);
});

test("two tracks and the authenticated leader deduplicate, advisors and unverified lookalikes do not become students", () => {
  const student = { role: "applicant", trust: "verified", studentVerified: true, userId: "synthetic-a" };
  const keys = [student, { ...student, role: "leader" }, { ...student, role: "member" },
    { ...student, userId: "synthetic-b" }, { ...student, role: "advisor" },
    { role: "member", trust: "unresolved", studentVerified: false, userId: null },
    { ...student, studentVerified: false },
  ].map(participationIdentityKey);
  assert.equal(new Set(keys.filter(Boolean)).size, 2);
  assert.equal(keys.filter(key => key === null).length, 3);
  assert.equal(participationIdentityKey({ role: "member", trust: "verified", studentVerified: true, verifiedStudentKey: "school-proof" }), "student:school-proof");
  assert.equal(participationIdentityKey({ ...student, trust: "conflict" }), null);
});

test("cohort accepts explicitly identified mixed-role students, preserves unknown demographics, rejects staff-only and inactive/unverified accounts", () => {
  const profile = { kind: "student", status: "active", emailVerified: true, explicitStudentGrant: true };
  assert.equal(inParticipationCohort(profile), true);
  for (const kind of ["teacher", "unknown", "test"]) assert.equal(inParticipationCohort({ ...profile, kind }), false);
  assert.equal(inParticipationCohort({ ...profile, explicitStudentGrant: false }), false);
  assert.equal(inParticipationCohort({ ...profile, status: "disabled" }), false);
  assert.equal(inParticipationCohort({ ...profile, emailVerified: false }), false);
  assert.equal(participationRate(0, 0), null);
  assert.equal(participationRate(0, 2), 0);
  assert.equal(participationRate(1, 2), 0.5);
  assert.throws(() => participationRate(3, 2));
});
