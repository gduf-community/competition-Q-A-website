/**
 * 名人堂 C0 合成 fixtures（仅合成人物，不含真实学生/教师数据）。
 *
 * 用途：
 * - `tests/unit/hall-of-fame-contract.test.ts` 校验 API 合同与兼容矩阵；
 * - 与 Web `tests/fixtures/hall-of-fame.ts`（C0 e99b90c）使用同一批合成 UUID，
 *   便于跨仓逐字段对拍，不表示真实接口已联调。
 */

import type {
  AdminHallOfFameEntry,
  AdminHallOfFameLegacyEntry,
  AdminHallOfFameMilestone,
  AdminHallOfFamePhotoRequest,
  HallOfFameCandidate,
  HallOfFameError,
  HallOfFameInviteRequest,
  HallOfFameLegacyInviteRequest,
  HallOfFamePhotoReviewRequest,
  MeHallOfFameEntry,
  MeHallOfFamePhotoRequest,
  PublicHallOfFameEntry,
  PublicHallOfFameLevelDetail,
  PublicHallOfFameNamesOverview,
  PublicProfile,
} from "@/lib/contracts/hall-of-fame";

export const SYNTHETIC_USER_IDS = {
  zhangOne: "10000000-0000-4000-8000-000000000101",
  zhangTwo: "10000000-0000-4000-8000-000000000102",
  liInvited: "10000000-0000-4000-8000-000000000103",
  chenCandidate: "10000000-0000-4000-8000-000000000104",
  wangActive: "10000000-0000-4000-8000-000000000105",
  zhaoHonorary: "10000000-0000-4000-8000-000000000106",
  legacyActive: "10000000-0000-4000-8000-000000000107",
  hiddenMember: "10000000-0000-4000-8000-000000000108",
  sunLevel1Honorary: "10000000-0000-4000-8000-000000000109",
  qianLevel2Honorary: "10000000-0000-4000-8000-000000000110",
  wuLevel3Serving: "10000000-0000-4000-8000-000000000111",
  zhengLevel1Serving: "10000000-0000-4000-8000-000000000112",
} as const;

export const SYNTHETIC_ENTRY_IDS = {
  wangActive: "20000000-0000-4000-8000-000000000205",
  zhaoHonorary: "20000000-0000-4000-8000-000000000206",
  legacyActive: "20000000-0000-4000-8000-000000000207",
  liInvited: "20000000-0000-4000-8000-000000000203",
  chenCandidate: "20000000-0000-4000-8000-000000000204",
  hiddenMember: "20000000-0000-4000-8000-000000000208",
  sunLevel1Honorary: "20000000-0000-4000-8000-000000000209",
  qianLevel2Honorary: "20000000-0000-4000-8000-000000000210",
  wuLevel3Serving: "20000000-0000-4000-8000-000000000211",
  zhengLevel1Serving: "20000000-0000-4000-8000-000000000212",
} as const;

export const SYNTHETIC_PHOTO_REQUEST_IDS = {
  pending: "30000000-0000-4000-8000-000000000301",
  approved: "30000000-0000-4000-8000-000000000302",
  rejected: "30000000-0000-4000-8000-000000000303",
  withdrawn: "30000000-0000-4000-8000-000000000304",
} as const;

export const SYNTHETIC_MILESTONE_IDS = {
  wangInducted: "40000000-0000-4000-8000-000000000401",
  wangPromoted: "40000000-0000-4000-8000-000000000402",
} as const;

export const SYNTHETIC_PORTRAIT_URL =
  "/api/portal/assets?key=uploads%2Fprivate%2Fhall_portrait%2Fuser-test%2Fportrait.webp&version=" +
  "a".repeat(64);

export const SYNTHETIC_PORTRAIT_THUMB_URL =
  "/api/portal/assets?key=uploads%2Fprivate%2Fhall_portrait%2Fuser-test%2Fportrait_thumb.webp&version=" +
  "b".repeat(64);

export const syntheticCandidates: HallOfFameCandidate[] = [
  {
    id: SYNTHETIC_USER_IDS.zhangOne,
    name: "张合成",
    grade: "2023级",
    college: "统计与数学学院",
    major: "数学与应用数学",
    alreadyInvited: false,
  },
  {
    id: SYNTHETIC_USER_IDS.zhangTwo,
    name: "张合成",
    grade: "2024级",
    college: "信息学院",
    major: "计算机科学与技术",
    alreadyInvited: false,
    maskedHint: "学号尾号 102",
  },
  {
    id: SYNTHETIC_USER_IDS.liInvited,
    name: "李已邀",
    grade: "2022级",
    college: "统计与数学学院",
    major: "应用统计学",
    alreadyInvited: true,
  },
];

export const syntheticCandidatesResponse = {
  users: syntheticCandidates,
};

export const syntheticInviteRequest: HallOfFameInviteRequest = {
  userId: SYNTHETIC_USER_IDS.zhangOne,
  level: 1,
  memberStatus: "serving",
  achievementYear: 2025,
  eventYear: 2026,
  inductionReason: "2025年取得统计建模大赛奖项，获邀加入一级成员。",
  tag: "统计建模",
};

export const syntheticLegacyInviteRequest: HallOfFameLegacyInviteRequest = {
  email: "zhang.two@example.invalid",
  tag: "历史邀请标签",
  bio: "旧客户端按邮箱邀请的合成成员。",
  status: "invited",
  displayOrder: 30,
};

/** 用于负向测试：userId 与 email 同时出现必须被 union 拒绝。 */
export const syntheticInviteWithBothIdentifiers = {
  ...syntheticInviteRequest,
  email: "both@example.invalid",
};

export const syntheticAdminMilestones: AdminHallOfFameMilestone[] = [
  {
    id: SYNTHETIC_MILESTONE_IDS.wangInducted,
    eventType: "inducted",
    fromLevel: null,
    toLevel: 1,
    achievementYear: 2024,
    eventYear: 2025,
    reason: "2024年取得数学建模竞赛省级一等奖，2025年入选一级成员。",
  },
  {
    id: SYNTHETIC_MILESTONE_IDS.wangPromoted,
    eventType: "promoted",
    fromLevel: 1,
    toLevel: 2,
    achievementYear: 2025,
    eventYear: 2026,
    reason: "2025年取得算法竞赛国家级奖项，2026年进阶二级成员。",
  },
];

export const syntheticAdminEntries: AdminHallOfFameEntry[] = [
  {
    id: SYNTHETIC_ENTRY_IDS.wangActive,
    userId: SYNTHETIC_USER_IDS.wangActive,
    userName: "王现役",
    displayName: "王现役",
    displayGrade: "2023级",
    displayCollege: "信息学院",
    displayMajor: "软件工程",
    college: "信息学院",
    tag: "算法竞赛一等奖",
    bio: "长期参与算法设计与数据建模赛事。",
    adminBio: null,
    status: "active",
    level: 2,
    memberStatus: "serving",
    photoStatus: "published",
    portraitUrl: SYNTHETIC_PORTRAIT_URL,
    portraitThumbUrl: SYNTHETIC_PORTRAIT_THUMB_URL,
    pendingPortraitUrl: null,
    publicConsentAt: "2026-10-01T08:00:00.000Z",
    revision: 3,
    displayOrder: 1,
    milestones: syntheticAdminMilestones,
    updatedAt: "2026-11-10T10:00:00.000Z",
  },
  {
    id: SYNTHETIC_ENTRY_IDS.zhaoHonorary,
    userId: SYNTHETIC_USER_IDS.zhaoHonorary,
    userName: "赵荣誉",
    displayName: "赵荣誉",
    displayGrade: "2021级",
    displayCollege: "金融与投资学院",
    displayMajor: "金融工程",
    college: "金融与投资学院",
    tag: "量化建模优秀成员",
    bio: "负责学院量化竞赛经验传承与队内分享。",
    adminBio: null,
    status: "active",
    level: 3,
    memberStatus: "honorary",
    photoStatus: "published",
    portraitUrl: SYNTHETIC_PORTRAIT_URL,
    portraitThumbUrl: SYNTHETIC_PORTRAIT_THUMB_URL,
    pendingPortraitUrl: null,
    publicConsentAt: "2026-10-02T08:00:00.000Z",
    revision: 2,
    displayOrder: 2,
    milestones: [],
    updatedAt: "2026-11-08T10:00:00.000Z",
  },
  {
    id: SYNTHETIC_ENTRY_IDS.sunLevel1Honorary,
    userId: SYNTHETIC_USER_IDS.sunLevel1Honorary,
    userName: "孙一级荣誉",
    displayName: "孙一级荣誉",
    displayGrade: "2020级",
    displayCollege: "统计与数学学院",
    displayMajor: "统计学",
    college: "统计与数学学院",
    tag: "统计建模",
    bio: "一级荣誉成员的合成样例。",
    adminBio: null,
    status: "active",
    level: 1,
    memberStatus: "honorary",
    photoStatus: "unsubmitted",
    portraitUrl: null,
    portraitThumbUrl: null,
    pendingPortraitUrl: null,
    publicConsentAt: "2026-09-20T08:00:00.000Z",
    revision: 1,
    displayOrder: 3,
    milestones: [],
    updatedAt: "2026-11-01T10:00:00.000Z",
  },
  {
    id: SYNTHETIC_ENTRY_IDS.qianLevel2Honorary,
    userId: SYNTHETIC_USER_IDS.qianLevel2Honorary,
    userName: "钱二级荣誉",
    displayName: "钱二级荣誉",
    displayGrade: "2021级",
    displayCollege: "经济贸易学院",
    displayMajor: "数字经济",
    college: "经济贸易学院",
    tag: "数据分析",
    bio: "二级荣誉成员的合成样例。",
    adminBio: null,
    status: "active",
    level: 2,
    memberStatus: "honorary",
    photoStatus: "unsubmitted",
    portraitUrl: null,
    portraitThumbUrl: null,
    pendingPortraitUrl: null,
    publicConsentAt: "2026-09-21T08:00:00.000Z",
    revision: 1,
    displayOrder: 4,
    milestones: [],
    updatedAt: "2026-11-01T10:00:00.000Z",
  },
  {
    id: SYNTHETIC_ENTRY_IDS.wuLevel3Serving,
    userId: SYNTHETIC_USER_IDS.wuLevel3Serving,
    userName: "吴三级现役",
    displayName: "吴三级现役",
    displayGrade: "2022级",
    displayCollege: "信息学院",
    displayMajor: "数据科学与大数据技术",
    college: "信息学院",
    tag: "数据挖掘",
    bio: "三级现役成员的合成样例。",
    adminBio: null,
    status: "active",
    level: 3,
    memberStatus: "serving",
    photoStatus: "published",
    portraitUrl: SYNTHETIC_PORTRAIT_URL,
    portraitThumbUrl: SYNTHETIC_PORTRAIT_THUMB_URL,
    pendingPortraitUrl: null,
    publicConsentAt: "2026-09-22T08:00:00.000Z",
    revision: 1,
    displayOrder: 5,
    milestones: [],
    updatedAt: "2026-11-01T10:00:00.000Z",
  },
  {
    id: SYNTHETIC_ENTRY_IDS.zhengLevel1Serving,
    userId: SYNTHETIC_USER_IDS.zhengLevel1Serving,
    userName: "郑一级现役",
    displayName: "郑一级现役",
    displayGrade: "2023级",
    displayCollege: "统计与数学学院",
    displayMajor: "应用统计学",
    college: "统计与数学学院",
    tag: "统计建模",
    bio: "一级现役成员的合成样例。",
    adminBio: null,
    status: "active",
    level: 1,
    memberStatus: "serving",
    photoStatus: "unsubmitted",
    portraitUrl: null,
    portraitThumbUrl: null,
    pendingPortraitUrl: null,
    publicConsentAt: "2026-09-23T08:00:00.000Z",
    revision: 1,
    displayOrder: 6,
    milestones: [],
    updatedAt: "2026-11-01T10:00:00.000Z",
  },
  {
    id: SYNTHETIC_ENTRY_IDS.legacyActive,
    userId: SYNTHETIC_USER_IDS.legacyActive,
    userName: "陈历史",
    displayName: null,
    displayGrade: null,
    displayCollege: null,
    displayMajor: null,
    college: "统计与数学学院",
    tag: "历史正式成员",
    bio: "早期入选成员，待补录等级与正式照片。",
    adminBio: null,
    status: "active",
    level: null,
    memberStatus: null,
    photoStatus: "unsubmitted",
    portraitUrl: null,
    portraitThumbUrl: null,
    pendingPortraitUrl: null,
    publicConsentAt: null,
    revision: 0,
    displayOrder: 10,
    milestones: [],
    updatedAt: "2026-09-01T00:00:00.000Z",
  },
  {
    id: SYNTHETIC_ENTRY_IDS.liInvited,
    userId: SYNTHETIC_USER_IDS.liInvited,
    userName: "李已邀",
    displayName: "李已邀",
    displayGrade: "2022级",
    displayCollege: "统计与数学学院",
    displayMajor: "应用统计学",
    college: "统计与数学学院",
    tag: "",
    bio: "",
    adminBio: null,
    status: "invited",
    level: 1,
    memberStatus: "serving",
    photoStatus: "unsubmitted",
    portraitUrl: null,
    portraitThumbUrl: null,
    pendingPortraitUrl: null,
    publicConsentAt: null,
    revision: 1,
    displayOrder: 20,
    milestones: [],
    updatedAt: "2026-11-15T09:00:00.000Z",
  },
  {
    id: SYNTHETIC_ENTRY_IDS.chenCandidate,
    userId: SYNTHETIC_USER_IDS.chenCandidate,
    userName: "周待审",
    displayName: "周待审",
    displayGrade: "2023级",
    displayCollege: "经济贸易学院",
    displayMajor: "数字经济",
    college: "经济贸易学院",
    tag: "数据分析一等奖",
    bio: "已提交资料和照片，等待审核。",
    adminBio: null,
    status: "candidate",
    level: 1,
    memberStatus: "serving",
    photoStatus: "pending",
    portraitUrl: null,
    portraitThumbUrl: null,
    pendingPortraitUrl: `/api/admin/hall-of-fame/photo-requests/${SYNTHETIC_PHOTO_REQUEST_IDS.pending}/preview`,
    publicConsentAt: "2026-11-15T10:00:00.000Z",
    revision: 2,
    displayOrder: 21,
    milestones: [],
    updatedAt: "2026-11-15T10:00:00.000Z",
  },
  {
    id: SYNTHETIC_ENTRY_IDS.hiddenMember,
    userId: SYNTHETIC_USER_IDS.hiddenMember,
    userName: "刘已藏",
    displayName: "刘已藏",
    displayGrade: "2022级",
    displayCollege: "会计学院",
    displayMajor: "大数据与会计",
    college: "会计学院",
    tag: "财务建模二等奖",
    bio: "当前已归档隐藏。",
    adminBio: null,
    status: "hidden",
    level: 1,
    memberStatus: "honorary",
    photoStatus: "published",
    portraitUrl: null,
    portraitThumbUrl: null,
    pendingPortraitUrl: null,
    publicConsentAt: "2026-08-01T00:00:00.000Z",
    revision: 4,
    displayOrder: 30,
    milestones: [],
    updatedAt: "2026-11-01T00:00:00.000Z",
  },
];

/** 旧管理响应兼容形状：刻意为 revision 缺失。 */
export const syntheticLegacyAdminEntry: AdminHallOfFameLegacyEntry = {
  id: SYNTHETIC_ENTRY_IDS.wangActive,
  userId: SYNTHETIC_USER_IDS.wangActive,
  userName: "王现役",
  displayName: "王现役",
  displayGrade: "2023级",
  displayCollege: "信息学院",
  displayMajor: "软件工程",
  college: "信息学院",
  tag: "算法竞赛一等奖",
  bio: "长期参与算法设计与数据建模赛事。",
  adminBio: null,
  status: "active",
  level: 2,
  memberStatus: "serving",
  photoStatus: "published",
  portraitUrl: SYNTHETIC_PORTRAIT_URL,
  portraitThumbUrl: SYNTHETIC_PORTRAIT_THUMB_URL,
  pendingPortraitUrl: null,
  publicConsentAt: "2026-10-01T08:00:00.000Z",
  displayOrder: 1,
  milestones: syntheticAdminMilestones,
  updatedAt: "2026-11-10T10:00:00.000Z",
};

export const syntheticLegacyAdminListResponse = {
  data: [syntheticLegacyAdminEntry],
  permissions: { canManage: true },
};

export const syntheticAdminListResponse = {
  data: syntheticAdminEntries,
  permissions: { canManage: true },
};

/** 督导视角：可读列表、无写权限。 */
export const syntheticAdminListSupervisorResponse = {
  data: syntheticAdminEntries,
  permissions: { canManage: false },
};

export const syntheticMeInvitedEntry: MeHallOfFameEntry = {
  id: SYNTHETIC_ENTRY_IDS.liInvited,
  status: "invited",
  level: 1,
  memberStatus: "serving",
  achievementYear: 2025,
  eventYear: 2026,
  inductionReason: "2025年取得统计建模大赛奖项，获邀加入一级成员。",
  displayName: "李已邀",
  displayGrade: "2022级",
  displayCollege: "统计与数学学院",
  displayMajor: "应用统计学",
  tag: "",
  bio: "",
  photoStatus: "unsubmitted",
  portraitUrl: null,
  portraitThumbUrl: null,
  pendingPortraitPreviewUrl: null,
  hasPortrait: false,
  publicConsentAt: null,
  revision: 1,
  requiresMigrationProfileFill: false,
};

export const syntheticMeCandidateEntry: MeHallOfFameEntry = {
  id: SYNTHETIC_ENTRY_IDS.chenCandidate,
  status: "candidate",
  level: 1,
  memberStatus: "serving",
  achievementYear: 2025,
  eventYear: 2026,
  inductionReason: "2025年取得数据分析竞赛奖项，获邀加入一级成员。",
  displayName: "周待审",
  displayGrade: "2023级",
  displayCollege: "经济贸易学院",
  displayMajor: "数字经济",
  tag: "数据分析一等奖",
  bio: "已提交资料和照片，等待审核。",
  photoStatus: "pending",
  portraitUrl: null,
  portraitThumbUrl: null,
  pendingPortraitPreviewUrl: `/api/admin/hall-of-fame/photo-requests/${SYNTHETIC_PHOTO_REQUEST_IDS.pending}/preview`,
  hasPortrait: false,
  publicConsentAt: "2026-11-15T10:00:00.000Z",
  revision: 2,
  requiresMigrationProfileFill: false,
};

export const syntheticMeActiveEntry: MeHallOfFameEntry = {
  id: SYNTHETIC_ENTRY_IDS.wangActive,
  status: "active",
  level: 2,
  memberStatus: "serving",
  achievementYear: 2024,
  eventYear: 2025,
  inductionReason: "2024年取得数学建模竞赛省级一等奖，2025年入选一级成员。",
  displayName: "王现役",
  displayGrade: "2023级",
  displayCollege: "信息学院",
  displayMajor: "软件工程",
  tag: "算法竞赛一等奖",
  bio: "长期参与算法设计与数据建模赛事。",
  photoStatus: "published",
  portraitUrl: SYNTHETIC_PORTRAIT_URL,
  portraitThumbUrl: SYNTHETIC_PORTRAIT_THUMB_URL,
  pendingPortraitPreviewUrl: null,
  hasPortrait: true,
  publicConsentAt: "2026-10-01T08:00:00.000Z",
  revision: 3,
  requiresMigrationProfileFill: false,
};

export const syntheticMeLegacyEntry: MeHallOfFameEntry = {
  id: SYNTHETIC_ENTRY_IDS.legacyActive,
  status: "active",
  level: null,
  memberStatus: null,
  achievementYear: null,
  eventYear: null,
  inductionReason: null,
  displayName: null,
  displayGrade: null,
  displayCollege: null,
  displayMajor: null,
  tag: "历史正式成员",
  bio: "早期入选成员，待补录等级与正式照片。",
  photoStatus: "unsubmitted",
  portraitUrl: null,
  portraitThumbUrl: null,
  pendingPortraitPreviewUrl: null,
  hasPortrait: false,
  publicConsentAt: null,
  revision: 0,
  requiresMigrationProfileFill: true,
};

export const syntheticMePhotoRequests: MeHallOfFamePhotoRequest[] = [
  {
    id: SYNTHETIC_PHOTO_REQUEST_IDS.pending,
    status: "pending",
    createdAt: "2026-11-15T12:00:00.000Z",
    reviewedAt: null,
    rejectionReason: null,
    expectedRevision: 3,
  },
  {
    id: SYNTHETIC_PHOTO_REQUEST_IDS.approved,
    status: "approved",
    createdAt: "2026-10-10T12:00:00.000Z",
    reviewedAt: "2026-10-11T09:00:00.000Z",
    rejectionReason: null,
    expectedRevision: 2,
  },
  {
    id: SYNTHETIC_PHOTO_REQUEST_IDS.rejected,
    status: "rejected",
    createdAt: "2026-10-01T12:00:00.000Z",
    reviewedAt: "2026-10-02T09:00:00.000Z",
    rejectionReason: "请提供正面清晰证件照或半身清晰近照。",
    expectedRevision: 1,
  },
  {
    id: SYNTHETIC_PHOTO_REQUEST_IDS.withdrawn,
    status: "withdrawn",
    createdAt: "2026-09-20T12:00:00.000Z",
    reviewedAt: null,
    rejectionReason: null,
    expectedRevision: 1,
  },
];

export const syntheticAdminPhotoRequests: AdminHallOfFamePhotoRequest[] = [
  {
    id: SYNTHETIC_PHOTO_REQUEST_IDS.pending,
    entryId: SYNTHETIC_ENTRY_IDS.wangActive,
    userId: SYNTHETIC_USER_IDS.wangActive,
    memberName: "王现役",
    level: 2,
    memberStatus: "serving",
    status: "pending",
    expectedRevision: 3,
    currentPortraitUrl: SYNTHETIC_PORTRAIT_URL,
    currentPortraitThumbUrl: SYNTHETIC_PORTRAIT_THUMB_URL,
    previewUrl: `/api/admin/hall-of-fame/photo-requests/${SYNTHETIC_PHOTO_REQUEST_IDS.pending}/preview`,
    rejectionReason: null,
    reviewerName: null,
    reviewedAt: null,
    createdAt: "2026-11-15T12:00:00.000Z",
  },
  {
    id: SYNTHETIC_PHOTO_REQUEST_IDS.approved,
    entryId: SYNTHETIC_ENTRY_IDS.sunLevel1Honorary,
    userId: SYNTHETIC_USER_IDS.sunLevel1Honorary,
    memberName: "孙一级荣誉",
    level: 1,
    memberStatus: "honorary",
    status: "approved",
    expectedRevision: 1,
    currentPortraitUrl: null,
    currentPortraitThumbUrl: null,
    previewUrl: null,
    rejectionReason: null,
    reviewerName: "审核管理员甲",
    reviewedAt: "2026-10-11T09:00:00.000Z",
    createdAt: "2026-10-10T12:00:00.000Z",
  },
  {
    id: SYNTHETIC_PHOTO_REQUEST_IDS.rejected,
    entryId: SYNTHETIC_ENTRY_IDS.zhaoHonorary,
    userId: SYNTHETIC_USER_IDS.zhaoHonorary,
    memberName: "赵荣誉",
    level: 3,
    memberStatus: "honorary",
    status: "rejected",
    expectedRevision: 2,
    currentPortraitUrl: SYNTHETIC_PORTRAIT_URL,
    currentPortraitThumbUrl: SYNTHETIC_PORTRAIT_THUMB_URL,
    previewUrl: null,
    rejectionReason: "照片模糊，建议重新上传清晰正面照。",
    reviewerName: "审核管理员甲",
    reviewedAt: "2026-10-02T09:00:00.000Z",
    createdAt: "2026-10-01T12:00:00.000Z",
  },
];

export const syntheticAdminPhotoRequestsResponse = {
  data: syntheticAdminPhotoRequests,
  total: 3,
  page: 1,
  pageSize: 20,
  permissions: { canManage: true, canViewPreview: true },
};

/** 督导只看列表，不获得私有预览与审批动作。 */
export const syntheticAdminPhotoRequestsSupervisorResponse = {
  data: [
    {
      ...syntheticAdminPhotoRequests[0],
      previewUrl: null,
    },
  ],
  total: 1,
  page: 1,
  pageSize: 20,
  permissions: { canManage: false, canViewPreview: false },
};

export const syntheticMePhotoRequestsResponse = {
  requests: syntheticMePhotoRequests,
  currentRevision: 3,
  permissions: { canApply: true },
};

export const syntheticPhotoReviewApprove: HallOfFamePhotoReviewRequest = {
  action: "approve",
  expectedRevision: 3,
};

export const syntheticPhotoReviewReject: HallOfFamePhotoReviewRequest = {
  action: "reject",
  expectedRevision: 3,
  reason: "照片模糊，请重新上传清晰正面照。",
};

export const syntheticUploadResponse = {
  files: [
    {
      photoKey:
        "hall_portrait/private/hall_portrait/user-test/portrait.webp",
      photoThumbKey:
        "hall_portrait/private/hall_portrait/user-test/portrait_thumb.webp",
      previewUrl:
        "/api/uploads?key=hall_portrait%2Fprivate%2Fhall_portrait%2Fuser-test%2Fportrait.webp",
    },
  ],
};

export const publicSyntheticMilestones = syntheticAdminMilestones.map(
  (milestone) => ({
    id: milestone.id,
    eventType: milestone.eventType,
    fromLevel: milestone.fromLevel,
    toLevel: milestone.toLevel,
    achievementYear: milestone.achievementYear,
    eventYear: milestone.eventYear,
    reason: milestone.reason,
  }),
);

const level1Members = [
  ...Array.from({ length: 25 }, (_, index) => ({
    id: `entry-level1-${index + 1}`,
    userId: `user-level1-${index + 1}`,
    displayName:
      index === 0
        ? "合成成员甲"
        : index === 1
          ? "合成成员甲"
          : index === 2
            ? "超长姓名欧阳合成测试同学"
            : `一级成员${index + 1}`,
  })),
  {
    id: SYNTHETIC_ENTRY_IDS.zhengLevel1Serving,
    userId: SYNTHETIC_USER_IDS.zhengLevel1Serving,
    displayName: "郑一级现役",
  },
];

export const syntheticPublicNamesOverview: PublicHallOfFameNamesOverview = {
  levels: [
    {
      level: 1,
      name: "一级成员",
      totalCount: level1Members.length,
      members: level1Members,
    },
    {
      level: 2,
      name: "二级成员",
      totalCount: 2,
      members: [
        {
          id: SYNTHETIC_ENTRY_IDS.wangActive,
          userId: SYNTHETIC_USER_IDS.wangActive,
          displayName: "王现役",
        },
        {
          id: SYNTHETIC_ENTRY_IDS.qianLevel2Honorary,
          userId: SYNTHETIC_USER_IDS.qianLevel2Honorary,
          displayName: "钱二级荣誉",
        },
      ],
    },
    {
      level: 3,
      name: "三级成员",
      totalCount: 1,
      members: [
        {
          id: SYNTHETIC_ENTRY_IDS.wuLevel3Serving,
          userId: SYNTHETIC_USER_IDS.wuLevel3Serving,
          displayName: "吴三级现役",
        },
      ],
    },
  ],
};

export const syntheticPublicNamesOverviewEmptyLevel: PublicHallOfFameNamesOverview =
  {
    levels: [
      syntheticPublicNamesOverview.levels[0],
      { level: 2, name: "二级成员", totalCount: 0, members: [] },
      { level: 3, name: "三级成员", totalCount: 0, members: [] },
    ],
  };

export const syntheticPublicLevel2Detail: PublicHallOfFameLevelDetail = {
  level: 2,
  name: "二级成员",
  description:
    "持续在高水平赛事中取得优异成绩并承担骨干引领作用的名人堂成员。",
  counts: { total: 2, serving: 1, honorary: 1 },
  members: [
    {
      id: SYNTHETIC_ENTRY_IDS.wangActive,
      userId: SYNTHETIC_USER_IDS.wangActive,
      displayName: "王现役",
      memberStatus: "serving",
      tag: "算法竞赛一等奖",
      displayGrade: "2023级",
      displayCollege: "信息学院",
      displayMajor: "软件工程",
      portraitUrl: SYNTHETIC_PORTRAIT_URL,
      portraitThumbUrl: SYNTHETIC_PORTRAIT_THUMB_URL,
      displayOrder: 1,
    },
    {
      id: SYNTHETIC_ENTRY_IDS.qianLevel2Honorary,
      userId: SYNTHETIC_USER_IDS.qianLevel2Honorary,
      displayName: "钱二级荣誉",
      memberStatus: "honorary",
      tag: "数据分析",
      displayGrade: "2021级",
      displayCollege: "经济贸易学院",
      displayMajor: "数字经济",
      portraitUrl: null,
      portraitThumbUrl: null,
      displayOrder: 4,
    },
  ],
};

export const syntheticPublicLevel3EmptyDetail: PublicHallOfFameLevelDetail = {
  level: 3,
  name: "三级成员",
  description:
    "在学院竞赛历程中具有代表性与深远影响的高阶名人堂成员。",
  counts: { total: 0, serving: 0, honorary: 0 },
  members: [],
};

export const syntheticPublicProfile: PublicProfile = {
  id: SYNTHETIC_USER_IDS.wangActive,
  name: "王现役",
  college: "信息学院",
  grade: "2023级",
  major: "软件工程",
  image: SYNTHETIC_PORTRAIT_URL,
  hallOfFame: {
    id: SYNTHETIC_ENTRY_IDS.wangActive,
    userId: SYNTHETIC_USER_IDS.wangActive,
    userName: "王现役",
    userImage: SYNTHETIC_PORTRAIT_URL,
    college: "信息学院",
    tag: "算法竞赛一等奖",
    bio: "长期参与算法设计与数据建模赛事。",
    displayOrder: 1,
    level: 2,
    memberStatus: "serving",
    displayName: "王现役",
    displayGrade: "2023级",
    displayCollege: "信息学院",
    displayMajor: "软件工程",
    portraitUrl: SYNTHETIC_PORTRAIT_URL,
    portraitThumbUrl: SYNTHETIC_PORTRAIT_THUMB_URL,
    milestones: publicSyntheticMilestones,
  },
  experiencePosts: [
    {
      id: "50000000-0000-4000-8000-000000000501",
      userId: SYNTHETIC_USER_IDS.wangActive,
      userName: "王现役",
      competitionTitle: "全国大学生数学建模竞赛",
      title: "数学建模团队分工与时间管理复盘",
      excerpt: "合成经验文章正文。",
      awardLevel: "省级一等奖",
      coverImage: null,
      publishedAt: "2025-10-20",
    },
  ],
};

export const syntheticLegacyPublicProfile: PublicProfile = {
  id: SYNTHETIC_USER_IDS.legacyActive,
  name: "陈历史",
  college: "统计与数学学院",
  image: null,
  hallOfFame: {
    id: SYNTHETIC_ENTRY_IDS.legacyActive,
    userId: SYNTHETIC_USER_IDS.legacyActive,
    userName: "陈历史",
    userImage: null,
    college: "统计与数学学院",
    tag: "历史正式成员",
    bio: "早期入选成员，待补录等级与正式照片。",
    displayOrder: 10,
    level: null,
    memberStatus: null,
  },
  experiencePosts: [],
};

/** 旧默认 `{entries}` 形状：不含任何新增字段，也必须能被新合同解析。 */
export const syntheticLegacyEntriesResponse = {
  entries: [
    {
      id: SYNTHETIC_ENTRY_IDS.legacyActive,
      userId: SYNTHETIC_USER_IDS.legacyActive,
      userName: "陈历史",
      userImage: null,
      college: "统计与数学学院",
      tag: "历史正式成员",
      bio: "早期入选成员，待补录等级与正式照片。",
      displayOrder: 10,
    } satisfies PublicHallOfFameEntry,
  ],
};

/** 空集合样例：候选、本人换照、管理照片申请。 */
export const syntheticEmptyCandidatesResponse = { users: [] };

export const syntheticEmptyMePhotoRequestsResponse = {
  requests: [],
  currentRevision: 0,
  permissions: { canApply: false },
};

export const syntheticEmptyAdminPhotoRequestsResponse = {
  data: [],
  total: 0,
  page: 1,
  pageSize: 20,
  permissions: { canManage: true, canViewPreview: true },
};

/** 三级都为空的总览：页面必须区分合法空等级与服务故障。 */
export const syntheticAllEmptyNamesOverview = {
  levels: [
    { level: 1, name: "一级成员", totalCount: 0, members: [] },
    { level: 2, name: "二级成员", totalCount: 0, members: [] },
    { level: 3, name: "三级成员", totalCount: 0, members: [] },
  ],
};

export const syntheticErrors: HallOfFameError[] = [
  {
    code: "VERSION_CONFLICT",
    message: "该记录已被其他操作更新，请先刷新最新状态后再核对提交。",
  },
  {
    code: "ALREADY_INVITED",
    message: "该用户已有名人堂记录，不能重复邀请。",
  },
  {
    code: "DUPLICATE_PENDING_REQUEST",
    message: "该成员已有待审核照片申请，请先撤回后再提交。",
  },
  {
    code: "FORBIDDEN",
    message: "当前账号无权执行该操作。",
  },
  {
    code: "NOT_FOUND",
    message: "对象不存在或不可见。",
  },
  {
    code: "RATE_LIMITED",
    message: "操作过于频繁，请稍后再试。",
  },
  {
    code: "UNAVAILABLE",
    message: "名人堂功能尚未初始化或依赖暂不可用。",
  },
];

export const synthetic409Conflict = {
  code: "VERSION_CONFLICT",
  message: "该记录已被其他操作更新，请先刷新最新状态后再核对提交。",
} as const;
