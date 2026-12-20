import assert from "node:assert/strict";
import { test } from "node:test";

import * as config from "@/lib/constants/hall-of-fame";
import * as contract from "@/lib/contracts/hall-of-fame";
import type {
  HallOfFameStatus as LegacyHallOfFameStatus,
  PublicHallOfFameEntry as LegacyPublicHallOfFameEntry,
  PublicProfile as LegacyPublicProfile,
} from "@/lib/contracts/profiles";
import * as fixtures from "../fixtures/hall-of-fame";

function assertRejected(
  schema: { safeParse: (value: unknown) => { success: boolean } },
  value: unknown,
  label: string,
) {
  assert.equal(schema.safeParse(value).success, false, label);
}

function collectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
    return keys;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      keys.add(key);
      collectKeys(child, keys);
    }
  }
  return keys;
}

function assertPublicPortraitUrls(value: unknown, path = "root") {
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      assertPublicPortraitUrls(item, `${path}[${index}]`),
    );
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    const childPath = `${path}.${key}`;
    if (
      typeof child === "string" &&
      (key === "portraitUrl" || key === "portraitThumbUrl" || key === "image" || key === "userImage")
    ) {
      assert.ok(!child.startsWith("/api/admin/"), `${childPath} must not be an admin preview`);
      assert.ok(!child.includes("/preview"), `${childPath} must not expose preview routes`);
      if (child.startsWith("/api/portal/assets")) {
        assert.match(child, /[?&]version=[a-f0-9]{64}/, `${childPath} needs a version`);
      }
    }
    assertPublicPortraitUrls(child, childPath);
  }
}

test("level config keeps order, confirmed honor names and explicit promotion targets", () => {
  assert.deepEqual([...config.HALL_OF_FAME_LEVEL_ORDER], [1, 2, 3]);
  assert.deepEqual([...config.getAllowedPromotionTargets(1)], [2, 3]);
  assert.deepEqual([...config.getAllowedPromotionTargets(2)], [3]);
  assert.deepEqual([...config.getAllowedPromotionTargets(3)], []);
  assert.deepEqual([...config.getAllowedPromotionTargets(null)], [1, 2, 3]);
  assert.deepEqual([...config.getAllowedPromotionTargets(2, { 2: [1, 3] })], [1, 3]);
  for (const level of config.HALL_OF_FAME_LEVEL_ORDER) {
    const meta = config.getHallOfFameLevelMeta(level);
    assert.equal(meta.level, level);
    assert.equal(meta.policyConfirmed, true);
    assert.equal(meta.shortName, meta.name);
  }
  assert.equal(config.getHallOfFameLevelMeta(1).name, "天骄");
  assert.equal(config.getHallOfFameLevelMeta(2).name, "地英");
  assert.equal(config.getHallOfFameLevelMeta(3).name, "人杰");
  assert.equal(config.HALL_OF_FAME_YEAR_MIN, 1990);
  assert.equal(config.HALL_OF_FAME_YEAR_MAX, 2100);
});

test("level segment parser only accepts exact 1/2/3", () => {
  assert.equal(config.parseHallOfFameLevelSegment("1"), 1);
  assert.equal(config.parseHallOfFameLevelSegment("2"), 2);
  assert.equal(config.parseHallOfFameLevelSegment("3"), 3);
  for (const value of ["0", "4", "01", "", "1.0", " 1", "1 ", "一"]) {
    assert.equal(config.parseHallOfFameLevelSegment(value), null, value);
  }
});

test("status values stay identical to the legacy profiles contract", () => {
  const legacyStatuses: readonly LegacyHallOfFameStatus[] =
    contract.HALL_OF_FAME_STATUSES;
  assert.deepEqual([...legacyStatuses], [
    "invited",
    "candidate",
    "active",
    "hidden",
  ]);
  const activeMatrix = new Set(
    fixtures.syntheticAdminEntries
      .filter((entry) => entry.status === "active")
      .map((entry) => `${entry.level}/${entry.memberStatus}`),
  );
  for (const level of [1, 2, 3]) {
    for (const memberStatus of ["serving", "honorary"]) {
      assert.ok(
        activeMatrix.has(`${level}/${memberStatus}`),
        `fixtures must cover level ${level} ${memberStatus}`,
      );
    }
  }
});

test("candidate and invite contracts parse and reject unsafe shapes", () => {
  assert.equal(contract.hallOfFameCandidatesResponseSchema.safeParse(fixtures.syntheticCandidatesResponse).success, true);
  assert.equal(contract.hallOfFameCandidatesResponseSchema.safeParse(fixtures.syntheticEmptyCandidatesResponse).success, true);
  for (const candidate of fixtures.syntheticCandidates) {
    assert.equal(contract.hallOfFameCandidateSchema.safeParse(candidate).success, true, candidate.id);
  }
  assert.equal(contract.hallOfFameCandidatesQuerySchema.safeParse({ q: "张合成" }).success, true);
  assertRejected(contract.hallOfFameCandidatesQuerySchema, { q: "" }, "empty q");
  assertRejected(contract.hallOfFameCandidatesQuerySchema, { q: "x".repeat(51) }, "q too long");
  assertRejected(contract.hallOfFameCandidatesQuerySchema, { q: "张三", page: 1 }, "unknown query field");

  assert.equal(contract.hallOfFameInviteRequestSchema.safeParse(fixtures.syntheticInviteRequest).success, true);
  assert.equal(contract.hallOfFameInviteRequestSchema.safeParse({ ...fixtures.syntheticInviteRequest, memberNumber: "25-01-001" }).success, true);
  assertRejected(contract.hallOfFameInviteRequestSchema, { ...fixtures.syntheticInviteRequest, memberNumber: "25-1-1" }, "invalid member number");
  assert.equal(contract.hallOfFameInviteRequestSchema.safeParse({ ...fixtures.syntheticInviteRequest, achievementYear: 1990, eventYear: 1990 }).success, true);
  assert.equal(contract.hallOfFameInviteRequestSchema.safeParse({ ...fixtures.syntheticInviteRequest, achievementYear: 2100, eventYear: 2100 }).success, true);
  assertRejected(contract.hallOfFameInviteRequestSchema, { ...fixtures.syntheticInviteRequest, eventYear: undefined }, "missing eventYear");
  assert.equal(contract.hallOfFameLegacyInviteRequestSchema.safeParse(fixtures.syntheticLegacyInviteRequest).success, true);
  assertRejected(contract.hallOfFameLegacyInviteRequestSchema, { ...fixtures.syntheticLegacyInviteRequest, status: "active" }, "legacy email cannot create active");
  assert.equal(contract.hallOfFameInviteRequestUnionSchema.safeParse(fixtures.syntheticInviteRequest).success, true);
  assert.equal(contract.hallOfFameInviteRequestUnionSchema.safeParse(fixtures.syntheticLegacyInviteRequest).success, true);
  assert.equal(contract.hallOfFameInviteRequestUnionSchema.safeParse(fixtures.syntheticInviteWithBothIdentifiers).success, false);
  assertRejected(contract.hallOfFameInviteRequestSchema, { ...fixtures.syntheticInviteRequest, eventYear: 2024 }, "event before achievement");
  assertRejected(contract.hallOfFameInviteRequestSchema, { ...fixtures.syntheticInviteRequest, achievementYear: 1989 }, "year below min");
  assertRejected(contract.hallOfFameInviteRequestSchema, { ...fixtures.syntheticInviteRequest, eventYear: 2101 }, "year above max");
  assertRejected(contract.hallOfFameInviteRequestSchema, { ...fixtures.syntheticInviteRequest, inductionReason: "" }, "empty reason");
  assertRejected(contract.hallOfFameInviteRequestSchema, { ...fixtures.syntheticInviteRequest, tag: "x".repeat(121) }, "tag too long");
  assertRejected(contract.hallOfFameInviteRequestSchema, { ...fixtures.syntheticInviteRequest, status: "active" }, "unknown invite field");
});

test("admin entry, list and edit contracts keep CAS and forbid direct level edits", () => {
  assert.equal(contract.adminHallOfFameListResponseSchema.safeParse(fixtures.syntheticAdminListResponse).success, true);
  assert.equal(contract.adminHallOfFameListResponseSchema.safeParse(fixtures.syntheticAdminListSupervisorResponse).success, true);
  assert.equal(contract.adminHallOfFameLegacyListResponseSchema.safeParse(fixtures.syntheticLegacyAdminListResponse).success, true);
  assert.equal(contract.adminHallOfFameLegacyEntrySchema.safeParse(fixtures.syntheticLegacyAdminEntry).success, true);
  assertRejected(contract.adminHallOfFameListResponseSchema, fixtures.syntheticLegacyAdminListResponse, "new admin list requires revision");
  for (const entry of fixtures.syntheticAdminEntries) {
    assert.equal(contract.adminHallOfFameEntrySchema.safeParse(entry).success, true, entry.id);
    assertRejected(contract.adminHallOfFameEntrySchema, { ...entry, revision: undefined }, "new admin entry requires revision");
  }
  assert.equal(contract.adminHallOfFameEntryResponseSchema.safeParse({ data: fixtures.syntheticAdminEntries[0] }).success, true);
  assert.equal(contract.hallOfFameSuccessResponseSchema.safeParse({ success: true }).success, true);
  assertRejected(contract.hallOfFameSuccessResponseSchema, { success: false }, "success must be true");

  assert.equal(contract.adminHallOfFameDeleteRequestSchema.safeParse({ expectedRevision: 3 }).success, true);
  assertRejected(contract.adminHallOfFameDeleteRequestSchema, {}, "delete requires expectedRevision");
  assertRejected(contract.adminHallOfFameDeleteRequestSchema, { expectedRevision: -1 }, "delete revision must be non-negative");
  assertRejected(contract.adminHallOfFameDeleteRequestSchema, { expectedRevision: 3, force: true }, "delete rejects unknown fields");

  const update = {
    expectedRevision: 3,
    displayName: "王现役",
    displayGrade: "2023级",
    displayCollege: "信息学院",
    displayMajor: "软件工程",
    memberStatus: "serving",
    status: "active",
    displayOrder: 1,
    tag: "算法竞赛一等奖",
    bio: "长期参与算法设计与数据建模赛事。",
    adminBio: null,
  };
  assert.equal(contract.hallOfFameAdminUpdateRequestSchema.safeParse(update).success, true);
  assert.equal(contract.hallOfFameAdminUpdateRequestSchema.parse({ ...update, memberNumber: " 25-01-001 " }).memberNumber, "25-01-001");
  assert.equal(contract.hallOfFameAdminUpdateRequestSchema.parse({ ...update, memberNumber: null }).memberNumber, null);
  assertRejected(contract.hallOfFameAdminUpdateRequestSchema, { ...update, memberNumber: "25-001" }, "invalid member number");
  assertRejected(contract.hallOfFameAdminUpdateRequestSchema, { ...update, level: 2 }, "level must go through milestones");
  assertRejected(contract.hallOfFameAdminUpdateRequestSchema, { ...update, expectedRevision: undefined }, "missing expectedRevision");
  assertRejected(contract.hallOfFameAdminUpdateRequestSchema, { ...update, displayName: "" }, "empty displayName");
  assertRejected(contract.hallOfFameAdminUpdateRequestSchema, { ...update, bio: "x".repeat(501) }, "bio too long");
  assertRejected(contract.hallOfFameAdminUpdateRequestSchema, { ...update, memberStatus: undefined }, "missing memberStatus");
});

test("milestone contract separates achievement year from event year", () => {
  const inducted = {
    eventType: "inducted",
    fromLevel: null,
    toLevel: 1,
    achievementYear: 2025,
    eventYear: 2026,
    reason: "2025年取得成绩，2026年入选。",
    expectedRevision: 0,
  };
  assert.equal(contract.hallOfFameMilestoneCreateRequestSchema.safeParse(inducted).success, true);
  const promoted = { ...inducted, eventType: "promoted", fromLevel: 1, toLevel: 2 };
  assert.equal(contract.hallOfFameMilestoneCreateRequestSchema.safeParse(promoted).success, true);
  assertRejected(contract.hallOfFameMilestoneCreateRequestSchema, { ...inducted, eventYear: 2024 }, "event before achievement");
  assertRejected(contract.hallOfFameMilestoneCreateRequestSchema, { ...inducted, reason: "" }, "empty reason");
  assertRejected(contract.hallOfFameMilestoneCreateRequestSchema, { ...inducted, expectedRevision: undefined }, "missing expectedRevision");
  assertRejected(contract.hallOfFameMilestoneCreateRequestSchema, { ...inducted, level: 1 }, "unknown field");
  assert.equal(contract.adminHallOfFameMilestoneSchema.safeParse(fixtures.syntheticAdminMilestones[0]).success, true);
});

test("me entry, first submission, active update and update response parse", () => {
  for (const entry of [
    fixtures.syntheticMeInvitedEntry,
    fixtures.syntheticMeCandidateEntry,
    fixtures.syntheticMeActiveEntry,
    fixtures.syntheticMeLegacyEntry,
  ]) {
    assert.equal(contract.meHallOfFameEntrySchema.safeParse(entry).success, true, entry.status);
    assert.equal(contract.meHallOfFameResponseSchema.safeParse({ entry }).success, true);
  }
  assert.equal(contract.meHallOfFameResponseSchema.safeParse({ entry: null }).success, true);

  const first = {
    displayName: "李已邀",
    displayGrade: "2022级",
    displayCollege: "统计与数学学院",
    displayMajor: "应用统计学",
    tag: "统计建模",
    bio: "首次填报的合成资料。",
    photoKey: "hall_portrait/private/hall_portrait/user-test/first.webp",
    photoThumbKey: null,
    publicConsent: true,
    expectedRevision: 1,
  };
  assert.equal(contract.meHallOfFameFirstSubmissionSchema.safeParse(first).success, true);
  assertRejected(contract.meHallOfFameFirstSubmissionSchema, { ...first, publicConsent: false }, "consent must be true");
  assertRejected(contract.meHallOfFameFirstSubmissionSchema, { ...first, photoKey: "" }, "photoKey required");
  assertRejected(contract.meHallOfFameFirstSubmissionSchema, { ...first, displayName: undefined }, "displayName required");

  const active = { tag: "算法竞赛一等奖", bio: "长期参与赛事。", expectedRevision: 3 };
  assert.equal(contract.meHallOfFameActiveUpdateSchema.safeParse(active).success, true);
  assertRejected(contract.meHallOfFameActiveUpdateSchema, { ...active, displayName: "王现役" }, "active cannot edit snapshot");
  assertRejected(contract.meHallOfFameActiveUpdateSchema, { ...active, level: 2 }, "active cannot edit level");
  for (const field of ["honorTitle", "awardProject", "memberNumber"]) {
    assertRejected(contract.meHallOfFameFirstSubmissionSchema, { ...first, [field]: "本人试填" }, field);
    assertRejected(contract.meHallOfFameActiveUpdateSchema, { ...active, [field]: "本人试改" }, field);
  }

  assert.equal(contract.meHallOfFameUpdateRequestSchema.safeParse(first).success, true);
  assert.equal(contract.meHallOfFameUpdateRequestSchema.safeParse(active).success, true);
  assert.equal(contract.meHallOfFameUpdateResponseSchema.safeParse({ id: fixtures.SYNTHETIC_ENTRY_IDS.liInvited, status: "candidate", revision: 2 }).success, true);
});

test("photo request and review contracts cover four states and 409 retry", () => {
  assert.equal(contract.meHallOfFamePhotoRequestsResponseSchema.safeParse(fixtures.syntheticMePhotoRequestsResponse).success, true);
  assert.equal(contract.meHallOfFamePhotoRequestsResponseSchema.safeParse(fixtures.syntheticEmptyMePhotoRequestsResponse).success, true);
  for (const request of fixtures.syntheticMePhotoRequests) {
    assert.equal(contract.meHallOfFamePhotoRequestSchema.safeParse(request).success, true, request.status);
  }
  assert.equal(contract.adminHallOfFamePhotoRequestsResponseSchema.safeParse(fixtures.syntheticAdminPhotoRequestsResponse).success, true);
  assert.equal(contract.adminHallOfFamePhotoRequestsResponseSchema.safeParse(fixtures.syntheticEmptyAdminPhotoRequestsResponse).success, true);
  assert.equal(contract.adminHallOfFamePhotoRequestsResponseSchema.safeParse(fixtures.syntheticAdminPhotoRequestsSupervisorResponse).success, true);
  assert.equal(contract.adminHallOfFamePhotoRequestsQuerySchema.safeParse({ page: "2", pageSize: "50", status: "pending" }).success, true);
  assert.equal(contract.adminHallOfFamePhotoRequestsQuerySchema.safeParse({ page: "2", pageSize: "50" }).success, true);
  assertRejected(contract.adminHallOfFamePhotoRequestsQuerySchema, { page: "0" }, "page must be positive");
  assertRejected(contract.adminHallOfFamePhotoRequestsQuerySchema, { pageSize: "101" }, "pageSize capped");
  assertRejected(contract.adminHallOfFamePhotoRequestsQuerySchema, { page: "1.5" }, "page must be integer");
  for (const request of fixtures.syntheticAdminPhotoRequests) {
    assert.equal(contract.adminHallOfFamePhotoRequestSchema.safeParse(request).success, true, request.status);
  }
  assert.equal(contract.adminHallOfFamePhotoReviewResponseSchema.safeParse({ data: { request: fixtures.syntheticAdminPhotoRequests[0], entry: fixtures.syntheticAdminEntries[0] } }).success, true);
  assert.equal(contract.meHallOfFamePhotoRequestCreateResponseSchema.safeParse({ data: fixtures.syntheticMePhotoRequests[0] }).success, true);

  const create = { photoKey: "hall_portrait/private/hall_portrait/user-test/new.webp", photoThumbKey: null, expectedRevision: 3 };
  assert.equal(contract.meHallOfFamePhotoRequestCreateSchema.safeParse(create).success, true);
  assertRejected(contract.meHallOfFamePhotoRequestCreateSchema, { ...create, expectedRevision: undefined }, "missing expectedRevision");
  assertRejected(contract.meHallOfFamePhotoRequestCreateSchema, { ...create, photoKey: "" }, "missing photoKey");

  assert.equal(contract.hallOfFamePhotoReviewRequestSchema.safeParse(fixtures.syntheticPhotoReviewApprove).success, true);
  assert.equal(contract.hallOfFamePhotoReviewRequestSchema.safeParse(fixtures.syntheticPhotoReviewReject).success, true);
  assertRejected(contract.hallOfFamePhotoReviewRequestSchema, { action: "reject", expectedRevision: 3 }, "reject reason required");
  assertRejected(contract.hallOfFamePhotoReviewRequestSchema, { action: "reject", expectedRevision: 3, reason: "x".repeat(301) }, "reason too long");
  assertRejected(contract.hallOfFamePhotoReviewRequestSchema, { action: "approve", expectedRevision: 3, reason: "not allowed" }, "approve has no reason");
});

test("public overview/detail/profile contracts enforce exact counts and three levels", () => {
  assert.equal(contract.publicHallOfFameNamesOverviewSchema.safeParse(fixtures.syntheticPublicNamesOverview).success, true);
  assert.equal(contract.publicHallOfFameNamesOverviewSchema.safeParse(fixtures.syntheticPublicNamesOverviewEmptyLevel).success, true);
  assert.equal(contract.publicHallOfFameNamesOverviewSchema.safeParse(fixtures.syntheticAllEmptyNamesOverview).success, true);
  assertRejected(contract.publicHallOfFameNamesOverviewSchema, {
    ...fixtures.syntheticPublicNamesOverview,
    levels: [...fixtures.syntheticPublicNamesOverview.levels].reverse(),
  }, "levels must stay 1,2,3");
  assertRejected(contract.publicHallOfFameNamesOverviewSchema, {
    levels: fixtures.syntheticPublicNamesOverview.levels.slice(0, 2),
  }, "all three levels are required");
  assertRejected(contract.publicHallOfFameNamesOverviewSchema, {
    levels: fixtures.syntheticPublicNamesOverview.levels.map((level) =>
      level.level === 2 ? { ...level, totalCount: 3 } : level,
    ),
  }, "totalCount must equal members length");

  assert.equal(contract.publicHallOfFameLevelDetailSchema.safeParse(fixtures.syntheticPublicLevel2Detail).success, true);
  assert.equal(contract.publicHallOfFameLevelDetailSchema.safeParse(fixtures.syntheticPublicLevel3EmptyDetail).success, true);
  assertRejected(contract.publicHallOfFameLevelDetailSchema, {
    ...fixtures.syntheticPublicLevel2Detail,
    counts: { total: 2, serving: 2, honorary: 0 },
  }, "counts must match member statuses");

  assert.equal(contract.publicProfileSchema.safeParse(fixtures.syntheticPublicProfile).success, true);
  assert.equal(contract.publicProfileSchema.safeParse(fixtures.syntheticLegacyPublicProfile).success, true);
  assert.equal(contract.publicProfileResponseSchema.safeParse({ profile: fixtures.syntheticPublicProfile }).success, true);
  assert.equal(contract.hallOfFameEntriesResponseSchema.safeParse(fixtures.syntheticLegacyEntriesResponse).success, true);
});

test("public portrait URL schema rejects admin preview, private keys and unversioned assets", () => {
  const badUrls = [
    "/api/admin/hall-of-fame/photo-requests/30000000-0000-4000-8000-000000000301/preview",
    "/api/uploads?key=uploads/private/hall_portrait/user-test/portrait.webp",
    "hall_portrait/private/hall_portrait/user-test/portrait.webp",
    "/api/portal/assets?key=uploads%2Fprivate%2Fhall_portrait%2Fuser-test%2Fportrait.webp",
    "/api/portal/assets?key=uploads%2Fprivate%2Fhall_portrait%2Fuser-test%2Fportrait.webp&version=short",
    "https://evil.example/portrait.webp",
    "https://gduf.example/api/portal/assets?key=uploads%2Fprivate%2Fhall_portrait%2Fuser-test%2Fportrait.webp&version=" + "a".repeat(64),
    "/\\evil.example/api/portal/assets?key=abc&version=" + "a".repeat(64),
  ];
  for (const url of badUrls) {
    assert.equal(contract.publicPortraitUrlSchema.safeParse(url).success, false, url);
    assertRejected(
      contract.publicHallOfFameDetailSchema,
      { ...fixtures.syntheticPublicProfile.hallOfFame, portraitUrl: url },
      `detail ${url}`,
    );
    assertRejected(
      contract.publicHallOfFameLevelMemberSchema,
      { ...fixtures.syntheticPublicLevel2Detail.members[0], portraitUrl: url },
      `level member ${url}`,
    );
  }
  assert.equal(contract.publicPortraitUrlSchema.safeParse(fixtures.SYNTHETIC_PORTRAIT_URL).success, true);
  assert.equal(
    contract.publicPortraitUrlSchema.safeParse(fixtures.SYNTHETIC_PORTRAIT_THUMB_URL).success,
    true,
  );
});

test("public DTOs never carry private keys, PII or internal review fields", () => {
  const forbidden = new Set([
    "photoKey",
    "photoThumbKey",
    "portraitKey",
    "portraitThumbKey",
    "pendingPortraitKey",
    "pendingPortraitThumbKey",
    "pendingPortraitUrl",
    "email",
    "studentNo",
    "memberNumber",
    "phone",
    "adminBio",
    "revision",
    "reviewerId",
    "reviewerName",
    "reviewComment",
    "rejectionReason",
    "publicConsentAt",
  ]);
  const keys = collectKeys([
    fixtures.syntheticPublicNamesOverview,
    fixtures.syntheticPublicNamesOverviewEmptyLevel,
    fixtures.syntheticPublicLevel2Detail,
    fixtures.syntheticPublicLevel3EmptyDetail,
    fixtures.syntheticPublicProfile,
    fixtures.syntheticLegacyPublicProfile,
    fixtures.syntheticLegacyEntriesResponse,
  ]);
  for (const key of forbidden) assert.ok(!keys.has(key), `public DTO leaked ${key}`);
  assertPublicPortraitUrls(fixtures.syntheticPublicProfile);
  assertPublicPortraitUrls(fixtures.syntheticPublicLevel2Detail);
});

test("new public DTO stays structurally compatible with the legacy contract types", () => {
  const legacyEntry: LegacyPublicHallOfFameEntry = fixtures.syntheticPublicProfile.hallOfFame;
  const legacyProfile: LegacyPublicProfile = fixtures.syntheticPublicProfile;
  assert.equal(legacyEntry.userId, fixtures.SYNTHETIC_USER_IDS.wangActive);
  assert.equal(legacyProfile.hallOfFame.userId, fixtures.SYNTHETIC_USER_IDS.wangActive);
});

test("view query contract only allows the three declared modes", () => {
  assert.equal(contract.hallOfFamePublicViewQuerySchema.safeParse({}).success, true);
  assert.equal(contract.hallOfFamePublicViewQuerySchema.safeParse({ view: "names" }).success, true);
  assert.equal(contract.hallOfFamePublicViewQuerySchema.safeParse({ view: "level", level: "1" }).success, true);
  assertRejected(contract.hallOfFamePublicViewQuerySchema, { view: "level", level: "0" }, "level 0");
  assertRejected(contract.hallOfFamePublicViewQuerySchema, { view: "level", level: "4" }, "level 4");
  assertRejected(contract.hallOfFamePublicViewQuerySchema, { view: "level" }, "level required");
  assertRejected(contract.hallOfFamePublicViewQuerySchema, { level: "1" }, "level needs view");
  assertRejected(contract.hallOfFamePublicViewQuerySchema, { view: "names", level: "1" }, "names has no level");
  assertRejected(contract.hallOfFamePublicViewQuerySchema, { view: "other" }, "unknown view");
});

test("upload response only exposes controlled references", () => {
  assert.equal(contract.hallPortraitUploadResponseSchema.safeParse(fixtures.syntheticUploadResponse).success, true);
  assertRejected(contract.hallPortraitUploadResponseSchema, { files: [] }, "empty files");
  assertRejected(contract.hallPortraitUploadResponseSchema, { files: [{ photoKey: "" }] }, "empty photoKey");
  assertRejected(contract.hallPortraitUploadResponseSchema, { files: [{ photoKey: "a", extra: true }] }, "unknown file field");
});

test("error contract maps stable codes to HTTP statuses", () => {
  for (const error of fixtures.syntheticErrors) {
    assert.equal(contract.hallOfFameErrorSchema.safeParse(error).success, true, error.code);
    assert.ok(contract.HALL_OF_FAME_ERROR_STATUS[error.code as contract.HallOfFameErrorCode] >= 400);
  }
  assert.equal(contract.hallOfFameErrorSchema.safeParse({ message: "仅 message 的旧错误" }).success, true);
  assertRejected(contract.hallOfFameErrorSchema, { message: "" }, "message required");
  assert.equal(fixtures.synthetic409Conflict.code, "VERSION_CONFLICT");
  const expectedStatus: Record<contract.HallOfFameErrorCode, number> = {
    INVALID_INPUT: 400,
    AUTH_REQUIRED: 401,
    FORBIDDEN: 403,
    NOT_FOUND: 404,
    VERSION_CONFLICT: 409,
    ALREADY_INVITED: 409,
    DUPLICATE_PENDING_REQUEST: 409,
    INVALID_STATE: 409,
    PAYLOAD_TOO_LARGE: 413,
    RATE_LIMITED: 429,
    UNAVAILABLE: 503,
  };
  for (const [code, status] of Object.entries(expectedStatus)) {
    assert.equal(contract.HALL_OF_FAME_ERROR_STATUS[code as contract.HallOfFameErrorCode], status, code);
  }
});
