import assert from "node:assert/strict";
import { test } from "node:test";
import type { Competition } from "@/lib/types";
import {
  buildApplicationSubmission,
  createApplicationSchema,
  createDefaultApplicationValues,
  createEmptyTeamMember,
  draftValues,
} from "@/components/competitions/application-form-model";
import {
  getSafeStorageItem,
  setSafeStorageItem,
  removeSafeStorageItem,
} from "@/lib/safe-storage";

const competition: Competition = {
  location:"",coverLabel:"",description:"",officialUrl:null,wechatArticleUrl:null,ctaLabelOverride:null,
  id: "synthetic-competition",
  title: "合成比赛",
  category: "数学",
  competitionYear: 2026,
  recognition: "unlisted",
  status: "registration_open",
  summary: "摘要",
  department: "学院",
  registrationMode: "team",
  ctaType: "internal_only",
  maxTeamSize: 3,
  advisorsRequired: true,
  subTracks: ["A", "B"],
  highlights: [],
  timeline: [],
  relatedQuestions: [],
  faqs: [],
  attachments: [],
};
const values = {
  ...createDefaultApplicationValues(),
  applicantName: "学生",
  studentId: "20260001",
  college: "金融学院",
  major: "金融学",
  grade: "2026",
  phone: "13800000000",
  email: "student@example.invalid",
  selectedSubTrack: "A",
  teamName: " 团队甲 ",
  teamMembers: [
    {
      ...createEmptyTeamMember(),
      name: "成员",
      studentId: "20260002",
      college: "金融学院",
      major: "金融学",
      grade: "2026",
      phone: "13800000001",
      email: "member@example.invalid",
    },
  ],
  advisors: [
    {
      name: "老师",
      college: "金融学院",
      major: "金融学",
      phone: "13800000002",
      email: "teacher@example.invalid",
    },
  ],
};

test("application mapper keeps individual/team DTOs and update versus track-change creation", () => {
  const team = buildApplicationSubmission(
    competition,
    values,
    "202610050001",
    "A",
  );
  assert.equal(team.url, "/api/applications/202610050001");
  assert.equal(team.method, "PUT");
  assert.equal(team.body.teamName, "团队甲");
  assert.deepEqual(team.body.teamMembers, values.teamMembers);
  const track = buildApplicationSubmission(
    competition,
    { ...values, selectedSubTrack: " B " },
    "202610050001",
    "A",
  );
  assert.equal(track.method, "POST");
  assert.equal(track.shouldCreateNewRegistration, true);
  assert.equal(track.body.selectedSubTrack, "B");
  const personal = buildApplicationSubmission(
    { ...competition, registrationMode: "individual", subTracks: [] },
    values,
  );
  assert.equal(personal.method, "POST");
  assert.equal(personal.body.teamName, undefined);
  assert.deepEqual(personal.body.teamMembers, []);
  assert.equal(personal.body.selectedSubTrack, undefined);
  assert.ok(!("applicantUserId" in personal.body));
  assert.equal(personal.body.mode, "individual");
});

test("legacy partial drafts replace empty arrays, filter removed tracks and reject malformed shapes", () => {
  const restored = draftValues(
    {
      applicantName: "未完成",
      teamMembers: [],
      advisors: [],
      selectedSubTrack: "removed",
    },
    true,
    ["A"],
  );
  assert.equal(restored.applicantName, "未完成");
  assert.equal(restored.selectedSubTrack, "");
  assert.deepEqual(restored.teamMembers, []);
  assert.deepEqual(restored.advisors, []);
  const personal = draftValues({ ...values, savedAt: 1 }, false, ["A"]);
  assert.equal(personal.teamName, "");
  assert.deepEqual(personal.teamMembers, []);
  for (const corrupt of [
    null,
    [],
    { phone: 123 },
    { teamMembers: [{}] },
    { advisors: "bad" },
  ])
    assert.throws(() =>
      draftValues(corrupt as Parameters<typeof draftValues>[0], true, []),
    );
  const first = createDefaultApplicationValues(),
    second = createDefaultApplicationValues();
  first.teamMembers.push(createEmptyTeamMember());
  assert.deepEqual(second.teamMembers, []);
});

test("shared form schema keeps member error paths and mandatory track/advisor checks", () => {
  const schema = createApplicationSchema(true, true, true, 2);
  assert.equal(schema.safeParse(values).success, true);
  const invalid = schema.safeParse({
    ...values,
    selectedSubTrack: "",
    teamMembers: [{ ...values.teamMembers[0], email: "bad" }],
    advisors: [],
  });
  assert.equal(invalid.success, false);
  if (!invalid.success) {
    const paths = invalid.error.issues.map((issue) => issue.path.join("."));
    assert.ok(paths.includes("teamMembers.0.email"));
    assert.ok(paths.includes("advisors"));
    assert.ok(paths.includes("selectedSubTrack"));
  }
});

test("disabled storage returns the existing safe fallback without crashing", (t) => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      get localStorage() {
        throw Error("synthetic denied");
      },
    },
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "window", old);
    else Reflect.deleteProperty(globalThis, "window");
  });
  assert.equal(getSafeStorageItem("application-draft:test"), null);
  assert.equal(setSafeStorageItem("application-draft:test", "{}"), false);
  assert.equal(removeSafeStorageItem("application-draft:test"), false);
});
