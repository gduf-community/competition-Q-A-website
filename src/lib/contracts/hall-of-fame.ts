/**
 * 名人堂 C0 跨仓合同（API 侧，待实现）。
 *
 * 本文件是 API #187 冻结的新增 DTO / 请求 / 响应 / 错误语义单点，供 A2/A4/A5/A6/A7
 * 实现时复用；它不改变现有 Route、Schema 或数据库。
 *
 * 与 Web 的对应关系：
 * - Web `src/lib/contracts/profiles.ts`（C0 提交 e99b90c，blob f80e414e…）是字段名与包裹形状的基准；
 * - 本文件必须与那个文件逐字段一致；若需修改，先改合同文档并重新对拍，不各自造 DTO；
 *
 * 与旧合同的边界：
 * - `src/lib/contracts/profiles.ts` 继续持有旧 `HallOfFameRow` / `PublicHallOfFameEntry` /
 *   `PublicProfile`，旧 Route 仍使用它们；本文件的同名类型只服务新增接口，A6 切换后再收敛。
 */

import { z } from "zod";

import {
  HALL_OF_FAME_LEVEL_ORDER,
  HALL_OF_FAME_PHOTO_ALLOWED_TYPES,
  HALL_OF_FAME_YEAR_MAX,
  HALL_OF_FAME_YEAR_MIN,
  parseHallOfFameLevelSegment,
  type HallOfFameLevel,
} from "@/lib/constants/hall-of-fame";

// ---------------------------------------------------------------------------
// 基础枚举与标量
// ---------------------------------------------------------------------------

export const HALL_OF_FAME_STATUSES = [
  "invited",
  "candidate",
  "active",
  "hidden",
] as const;
export const hallOfFameStatusSchema = z.enum(HALL_OF_FAME_STATUSES);
export type HallOfFameStatus = z.infer<typeof hallOfFameStatusSchema>;

export const HALL_OF_FAME_MEMBER_STATUSES = ["serving", "honorary"] as const;
export const hallOfFameMemberStatusSchema = z.enum(
  HALL_OF_FAME_MEMBER_STATUSES,
);
export type HallOfFameMemberStatus = z.infer<
  typeof hallOfFameMemberStatusSchema
>;

export const HALL_OF_FAME_PHOTO_STATUSES = [
  "unsubmitted",
  "pending",
  "published",
] as const;
export const hallOfFamePhotoStatusSchema = z.enum(
  HALL_OF_FAME_PHOTO_STATUSES,
);
export type HallOfFamePhotoStatus = z.infer<
  typeof hallOfFamePhotoStatusSchema
>;

export const HALL_OF_FAME_PHOTO_REQUEST_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "withdrawn",
] as const;
export const hallOfFamePhotoRequestStatusSchema = z.enum(
  HALL_OF_FAME_PHOTO_REQUEST_STATUSES,
);
export type HallOfFamePhotoRequestStatus = z.infer<
  typeof hallOfFamePhotoRequestStatusSchema
>;

export const HALL_OF_FAME_MILESTONE_EVENT_TYPES = [
  "inducted",
  "promoted",
] as const;
export const hallOfFameMilestoneEventTypeSchema = z.enum(
  HALL_OF_FAME_MILESTONE_EVENT_TYPES,
);
export type HallOfFameMilestoneEventType = z.infer<
  typeof hallOfFameMilestoneEventTypeSchema
>;

export const hallOfFameLevelSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
]);

export const hallOfFameYearSchema = z
  .number()
  .int()
  .min(HALL_OF_FAME_YEAR_MIN)
  .max(HALL_OF_FAME_YEAR_MAX);

export const hallOfFameRevisionSchema = z.number().int().min(0);

/**
 * 公开照片 URL 的出口白名单：
 * - `/api/portal/assets?key=...&version=<64 hex>`（服务端签发版本，仍须重查发布资格）；
 * - 旧公开上传 `/api/uploads?key=uploads/public/...`；
 * - 拒绝后台 preview、私有 `uploads/private/...`、裸 key、缺失/伪造 version 和外链。
 */
const PUBLIC_ASSET_VERSION_RE = /^[a-f0-9]{64}$/i;
const PUBLIC_URL_BASE = new URL("https://web.invalid");
export function isSafePublicPortraitUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  // API 的素材服务返回站内相对 URL；公开 DTO 不接受任意 host、协议相对外链或反斜杠。
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) return false;
  let url: URL;
  try {
    url = new URL(trimmed, PUBLIC_URL_BASE);
  } catch {
    return false;
  }
  // WHATWG URL 可能把 "/\\evil.example/..." 解析成外部 origin；必须再校验解析结果。
  if (url.origin !== PUBLIC_URL_BASE.origin) return false;
  if (url.pathname === "/api/portal/assets") {
    const key = url.searchParams.get("key")?.trim() ?? "";
    const version = url.searchParams.get("version")?.trim() ?? "";
    return key.length > 0 && !key.includes("..") && PUBLIC_ASSET_VERSION_RE.test(version);
  }
  if (url.pathname === "/api/uploads") {
    const key = (url.searchParams.get("key") ?? "")
      .replace(/\\/g, "/")
      .replace(/^\/+/, "");
    return key.startsWith("uploads/public/") && !key.includes("..");
  }
  if (/\/photo-requests\/[^/]+\/preview$/i.test(url.pathname)) return false;
  return false;
}
export const publicPortraitUrlSchema = z.string().refine(
  isSafePublicPortraitUrl,
  "公开照片必须是带有效 version 的受控公开素材 URL，不能是后台预览、私有 key 或外链",
);

// ---------------------------------------------------------------------------
// 错误合同
// ---------------------------------------------------------------------------

/**
 * 错误体至少包含 `message`；`code` 为新增稳定错误码，Web 只依赖 HTTP status 与
 * `message`，因此 `code` 是向后兼容的增量。旧名人堂 Route 暂时可能只返回 `message`。
 */
export const HALL_OF_FAME_ERROR_CODES = [
  "INVALID_INPUT",
  "AUTH_REQUIRED",
  "FORBIDDEN",
  "NOT_FOUND",
  "VERSION_CONFLICT",
  "ALREADY_INVITED",
  "DUPLICATE_PENDING_REQUEST",
  "INVALID_STATE",
  "PAYLOAD_TOO_LARGE",
  "RATE_LIMITED",
  "UNAVAILABLE",
] as const;
export type HallOfFameErrorCode =
  (typeof HALL_OF_FAME_ERROR_CODES)[number];

export const HALL_OF_FAME_ERROR_STATUS: Record<
  HallOfFameErrorCode,
  number
> = {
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

export const hallOfFameErrorSchema = z.object({
  code: z.enum(HALL_OF_FAME_ERROR_CODES).optional(),
  message: z.string().min(1),
  field: z.string().optional(),
});
export type HallOfFameError = z.infer<typeof hallOfFameErrorSchema>;

// ---------------------------------------------------------------------------
// 姓名候选与邀请
// ---------------------------------------------------------------------------

export const hallOfFameCandidateSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  grade: z.string().nullable(),
  college: z.string().nullable(),
  major: z.string().nullable(),
  alreadyInvited: z.boolean(),
  /** 同名时的可选脱敏提示（如「学号尾号 102」）；不得含完整学号/邮箱/手机号。 */
  maskedHint: z.string().max(20).nullable().optional(),
});
export type HallOfFameCandidate = z.infer<
  typeof hallOfFameCandidateSchema
>;

export const hallOfFameCandidatesQuerySchema = z.strictObject({
  q: z.string().trim().min(1, "请输入姓名关键词").max(50),
});

export const hallOfFameCandidatesResponseSchema = z.strictObject({
  users: z.array(hallOfFameCandidateSchema),
});

/** 新 Web 只消费该形状：用姓名候选确认后的 userId，不接受客户端传来的身份字段。 */
export const hallOfFameInviteRequestSchema = z
  .strictObject({
    userId: z.string().trim().min(1, "请先选择受邀成员"),
    level: hallOfFameLevelSchema,
    memberStatus: hallOfFameMemberStatusSchema,
    achievementYear: hallOfFameYearSchema,
    eventYear: hallOfFameYearSchema,
    inductionReason: z
      .string()
      .trim()
      .min(1, "请填写入选理由")
      .max(500, "入选理由最多 500 字"),
    tag: z.string().trim().max(120, "标签最多 120 字").optional(),
    memberNumber: z.string().trim().regex(/^\d{2}-\d{2}-\d{3}$/, "学生编号格式应为 25-01-001").optional(),
    awardProject: z.string().trim().max(255, "获奖项目最多 255 字").optional(),
  })
  .refine((value) => value.achievementYear <= value.eventYear, {
    message: "入选年份不能早于成绩年份",
    path: ["eventYear"],
  });
export type HallOfFameInviteRequest = z.infer<
  typeof hallOfFameInviteRequestSchema
>;

/**
 * 过渡期旧客户端兼容：只按 email 定位用户，保留旧的 tag/bio/adminBio/status/displayOrder。
 * 旧请求不允许直接把 status 设为 active：首次公开前必须有正式照片、主动同意和资料核验，
 * A2 必须在所有激活入口统一执行该前置条件。退出条件见合同文档。
 */
export const hallOfFameLegacyInviteRequestSchema = z.strictObject({
  email: z.string().email("请输入有效邮箱地址。"),
  tag: z.string().trim().max(120).optional(),
  bio: z.string().trim().max(2000).optional(),
  adminBio: z.string().trim().max(2000).nullable().optional(),
  status: z.enum(["invited", "candidate"]).optional(),
  displayOrder: z.number().int().optional(),
});
export type HallOfFameLegacyInviteRequest = z.infer<
  typeof hallOfFameLegacyInviteRequestSchema
>;

/** 二选一：新 userId 形状或旧 email 形状；同时提供两个标识会被 union 拒绝。 */
export const hallOfFameInviteRequestUnionSchema = z.union([
  hallOfFameInviteRequestSchema,
  hallOfFameLegacyInviteRequestSchema,
]);
export type HallOfFameInviteRequestPayload = z.infer<
  typeof hallOfFameInviteRequestUnionSchema
>;

// ---------------------------------------------------------------------------
// 里程碑
// ---------------------------------------------------------------------------

export const adminHallOfFameMilestoneSchema = z.strictObject({
  id: z.string(),
  eventType: hallOfFameMilestoneEventTypeSchema,
  fromLevel: hallOfFameLevelSchema.nullable(),
  toLevel: hallOfFameLevelSchema,
  achievementYear: hallOfFameYearSchema,
  eventYear: hallOfFameYearSchema,
  reason: z.string().max(500),
  createdAt: z.string().optional(),
});
export type AdminHallOfFameMilestone = z.infer<
  typeof adminHallOfFameMilestoneSchema
>;

export const hallOfFameMilestoneCreateRequestSchema = z
  .strictObject({
    eventType: hallOfFameMilestoneEventTypeSchema,
    fromLevel: hallOfFameLevelSchema.nullable(),
    toLevel: hallOfFameLevelSchema,
    memberStatus: hallOfFameMemberStatusSchema.optional(),
    achievementYear: hallOfFameYearSchema,
    eventYear: hallOfFameYearSchema,
    reason: z
      .string()
      .trim()
      .min(1, "请填写入选或进阶理由")
      .max(500, "理由最多 500 字"),
    expectedRevision: hallOfFameRevisionSchema,
  })
  .refine((value) => value.achievementYear <= value.eventYear, {
    message: "进阶或入选年份不能早于取得成绩年份",
    path: ["eventYear"],
  });
export type HallOfFameMilestoneCreateRequest = z.infer<
  typeof hallOfFameMilestoneCreateRequestSchema
>;

// ---------------------------------------------------------------------------
// 管理端 DTO
// ---------------------------------------------------------------------------

export const hallInvitationChangeSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("correctLevel"),
    expectedRevision: hallOfFameRevisionSchema,
    toLevel: hallOfFameLevelSchema,
  }),
  z.strictObject({
    action: z.literal("reinvite"),
    expectedRevision: hallOfFameRevisionSchema,
    invitation: hallOfFameInviteRequestSchema.refine(value => z.uuid().safeParse(value.userId).success, { message: "邀请对象无效。" }),
  }),
]);
export type HallInvitationChange = z.infer<typeof hallInvitationChangeSchema>;

const adminHallOfFameEntryBaseSchema = z.strictObject({
  canReinvite: z.boolean().optional(),
  canCorrectLevel: z.boolean().optional(),
  id: z.string(),
  userId: z.string(),
  userName: z.string(),
  displayName: z.string().max(100).nullable().optional(),
  displayGrade: z.string().max(64).nullable().optional(),
  displayCollege: z.string().max(120).nullable().optional(),
  displayMajor: z.string().max(120).nullable().optional(),
  memberNumber: z.string().nullable().optional(),
  awardProject: z.string().max(255).nullable().optional(),
  college: z.string().nullable(),
  tag: z.string().max(120),
  bio: z.string(),
  adminBio: z.string().nullable(),
  status: hallOfFameStatusSchema,
  level: hallOfFameLevelSchema.nullable().optional(),
  memberStatus: hallOfFameMemberStatusSchema.nullable().optional(),
  photoStatus: hallOfFamePhotoStatusSchema.optional(),
  /** 最近一次照片申请的审核状态；首次照片和换照共用同一队列。 */
  photoReviewStatus: z.enum(["unsubmitted", "pending", "approved", "rejected"]).optional(),
  portraitUrl: publicPortraitUrlSchema.nullable().optional(),
  portraitThumbUrl: publicPortraitUrlSchema.nullable().optional(),
  pendingPortraitUrl: z.string().nullable().optional(),
  approvedPortraitUrl: z.string().nullable().optional(),
  publicConsentAt: z.string().nullable().optional(),
  displayOrder: z.number().int(),
  milestones: z.array(adminHallOfFameMilestoneSchema).optional(),
  updatedAt: z.string().optional(),
});

/** 新版管理响应必须带 revision：客户端下一次编辑/删除要用它做 CAS。 */
export const adminHallOfFameEntrySchema = adminHallOfFameEntryBaseSchema.extend({
  revision: hallOfFameRevisionSchema,
});
export type AdminHallOfFameEntry = z.infer<
  typeof adminHallOfFameEntrySchema
>;

/** 旧 API 响应的兼容形状：revision 可能缺失；新功能不得再返回该形状。 */
export const adminHallOfFameLegacyEntrySchema =
  adminHallOfFameEntryBaseSchema.extend({
    revision: hallOfFameRevisionSchema.optional(),
  });
export type AdminHallOfFameLegacyEntry = z.infer<
  typeof adminHallOfFameLegacyEntrySchema
>;

export const adminHallOfFameListResponseSchema = z.strictObject({
  data: z.array(adminHallOfFameEntrySchema),
  permissions: z
    .strictObject({
      canManage: z.boolean().optional(),
    })
    .optional(),
  message: z.string().optional(),
});

/** 旧 API 列表的兼容形状；只用于旧响应解析/对拍。 */
export const adminHallOfFameLegacyListResponseSchema = z.strictObject({
  data: z.array(adminHallOfFameLegacyEntrySchema),
  permissions: z
    .strictObject({
      canManage: z.boolean().optional(),
    })
    .optional(),
  message: z.string().optional(),
});

export const adminHallOfFameEntryResponseSchema = z.strictObject({
  data: adminHallOfFameEntrySchema,
});

/** DELETE / 撤回类接口的确认体；不返回被删对象，避免旧客户端依赖已删除内容。 */
export const hallOfFameSuccessResponseSchema = z.strictObject({
  success: z.literal(true),
});

/**
 * 管理编辑不直接改 level（等级变化必须走 milestones）；`level` 在这里是未知字段，strict 会拒绝。
 */
export const hallOfFameAdminUpdateRequestSchema = z.strictObject({
  expectedRevision: hallOfFameRevisionSchema,
  displayName: z.string().trim().min(1, "请填写展示姓名").max(100),
  displayGrade: z.string().trim().max(64).nullable().optional(),
  displayCollege: z.string().trim().max(120).nullable().optional(),
  displayMajor: z.string().trim().max(120).nullable().optional(),
  memberNumber: z.string().trim().regex(/^\d{2}-\d{2}-\d{3}$/, "学生编号格式应为 25-01-001").nullable().optional(),
  awardProject: z.string().trim().max(255).nullable().optional(),
  memberStatus: hallOfFameMemberStatusSchema,
  status: hallOfFameStatusSchema,
  displayOrder: z.number().int(),
  tag: z.string().trim().max(120),
  bio: z.string().trim().max(500),
  adminBio: z.string().trim().max(500).nullable().optional(),
});
export type HallOfFameAdminUpdateRequest = z.infer<
  typeof hallOfFameAdminUpdateRequestSchema
>;

/**
 * 管理删除/撤回也不是无条件 DELETE：必须带当前 revision，服务端做条件删除。
 * 版本不匹配、目标已激活或已被其他操作改变时返回 409，不能静默删除。
 */
export const adminHallOfFameDeleteRequestSchema = z.strictObject({
  expectedRevision: hallOfFameRevisionSchema,
});
export type HallOfFameAdminDeleteRequest = z.infer<
  typeof adminHallOfFameDeleteRequestSchema
>;

// ---------------------------------------------------------------------------
// 本人端 DTO
// ---------------------------------------------------------------------------

export const meHallOfFameEntrySchema = z.strictObject({
  id: z.string().optional(),
  status: hallOfFameStatusSchema,
  level: hallOfFameLevelSchema.nullable().optional(),
  memberStatus: hallOfFameMemberStatusSchema.nullable().optional(),
  achievementYear: hallOfFameYearSchema.nullable().optional(),
  eventYear: hallOfFameYearSchema.nullable().optional(),
  inductionReason: z.string().max(500).nullable().optional(),
  displayName: z.string().max(100).nullable().optional(),
  displayGrade: z.string().max(64).nullable().optional(),
  displayCollege: z.string().max(120).nullable().optional(),
  displayMajor: z.string().max(120).nullable().optional(),
  awardProject: z.string().max(255).nullable().optional(),
  tag: z.string().max(120),
  bio: z.string(),
  photoStatus: hallOfFamePhotoStatusSchema.optional(),
  photoReviewStatus: z.enum(["unsubmitted", "pending", "approved", "rejected"]).optional(),
  photoReviewComment: z.string().max(300).nullable().optional(),
  photoReviewedAt: z.string().nullable().optional(),
  photoRequestKind: z.enum(["initial", "rephoto"]).optional(),
  portraitUrl: z.string().nullable().optional(),
  portraitThumbUrl: z.string().nullable().optional(),
  pendingPortraitPreviewUrl: z.string().nullable().optional(),
  /** 仅本人可见。可沿用的本轮首次照片申请，不能用文件路径替代。 */
  currentPhotoRequestId: z.uuid().optional(),
  hasPortrait: z.boolean().optional(),
  publicConsentAt: z.string().nullable().optional(),
  revision: hallOfFameRevisionSchema.optional(),
  requiresMigrationProfileFill: z.boolean().optional(),
});
export type MeHallOfFameEntry = z.infer<typeof meHallOfFameEntrySchema>;

/** invited / candidate 的首次或未公开资料提交；照片与主动公开同意均为必填。 */
export const meHallOfFameFirstSubmissionSchema = z.strictObject({
  displayName: z.string({ error: "请填写展示姓名" }).trim().min(1, "请填写展示姓名").max(100),
  displayGrade: z.string({ error: "请填写展示年级" }).trim().min(1, "请填写展示年级").max(64),
  displayCollege: z.string({ error: "请填写展示学院" }).trim().min(1, "请填写展示学院").max(120),
  displayMajor: z.string({ error: "请填写展示专业" }).trim().min(1, "请填写展示专业").max(120),
  tag: z.string({ error: "请填写你的竞赛标签" }).trim().min(1, "请填写你的竞赛标签").max(120),
  bio: z.string({ error: "简介为选填项" }).trim().max(500).default(""),
  photoKey: z.string({ error: "请先上传本人照片" }).trim().min(1, "请先上传本人照片"),
  photoThumbKey: z.string().trim().min(1).nullable().optional(),
  publicConsent: z.literal(true, {
    error: "请勾选同意公开展示你的名人堂资料与照片",
  }),
  expectedRevision: hallOfFameRevisionSchema,
});
export type MeHallOfFameFirstSubmission = z.infer<
  typeof meHallOfFameFirstSubmissionSchema
>;

/** 仅修改候选资料时明确绑定本人核对的已有照片，禁止同时传新图。 */
export const meHallOfFameCandidateUpdateSchema = meHallOfFameFirstSubmissionSchema
  .omit({ photoKey: true, photoThumbKey: true })
  .extend({ keepPhotoRequestId: z.uuid() });

/** active 成员只允许改 tag/bio；level、照片、status 只能走管理流程或照片申请。 */
export const meHallOfFameActiveUpdateSchema = z.strictObject({
  tag: z.string({ error: "请填写你的竞赛标签" }).trim().min(1, "请填写你的竞赛标签").max(120),
  bio: z.string({ error: "简介为选填项" }).trim().max(500).default(""),
  expectedRevision: hallOfFameRevisionSchema.optional(),
});
export type MeHallOfFameActiveUpdate = z.infer<
  typeof meHallOfFameActiveUpdateSchema
>;

export const meHallOfFameUpdateRequestSchema = z.union([
  meHallOfFameFirstSubmissionSchema,
  meHallOfFameCandidateUpdateSchema,
  meHallOfFameActiveUpdateSchema,
]);
export type MeHallOfFameUpdateRequest = z.infer<typeof meHallOfFameUpdateRequestSchema>;

export const meHallOfFameResponseSchema = z.strictObject({
  entry: meHallOfFameEntrySchema.nullable(),
});

export const meHallOfFameUpdateResponseSchema = z.strictObject({
  id: z.string(),
  status: hallOfFameStatusSchema,
  revision: hallOfFameRevisionSchema,
});

// ---------------------------------------------------------------------------
// 照片申请
// ---------------------------------------------------------------------------

export const meHallOfFamePhotoRequestSchema = z.strictObject({
  id: z.string(),
  status: hallOfFamePhotoRequestStatusSchema,
  createdAt: z.string(),
  reviewedAt: z.string().nullable().optional(),
  rejectionReason: z.string().max(300).nullable().optional(),
  expectedRevision: hallOfFameRevisionSchema.optional(),
});
export type MeHallOfFamePhotoRequest = z.infer<
  typeof meHallOfFamePhotoRequestSchema
>;

export const meHallOfFamePhotoRequestsResponseSchema = z.strictObject({
  requests: z.array(meHallOfFamePhotoRequestSchema),
  currentRevision: hallOfFameRevisionSchema.optional(),
  permissions: z
    .strictObject({
      canApply: z.boolean().optional(),
    })
    .optional(),
});

export const meHallOfFamePhotoRequestCreateSchema = z.strictObject({
  photoKey: z.string().trim().min(1, "请先上传新照片"),
  photoThumbKey: z.string().trim().min(1).nullable().optional(),
  expectedRevision: hallOfFameRevisionSchema,
});
export type MeHallOfFamePhotoRequestCreate = z.infer<
  typeof meHallOfFamePhotoRequestCreateSchema
>;

export const meHallOfFamePhotoRequestCreateResponseSchema = z.strictObject({
  data: meHallOfFamePhotoRequestSchema,
});

export const adminHallOfFamePhotoRequestSchema = z.strictObject({
  id: z.string(),
  entryId: z.string(),
  userId: z.string(),
  memberName: z.string(),
  level: hallOfFameLevelSchema.nullable().optional(),
  memberStatus: hallOfFameMemberStatusSchema.nullable().optional(),
  /** 申请对应的成员状态；initial 表示首次照片，rephoto 表示 active 成员换照。 */
  entryStatus: hallOfFameStatusSchema.optional(),
  requestKind: z.enum(["initial", "rephoto"]).optional(),
  status: hallOfFamePhotoRequestStatusSchema,
  expectedRevision: hallOfFameRevisionSchema,
  currentPortraitUrl: z.string().nullable().optional(),
  currentPortraitThumbUrl: z.string().nullable().optional(),
  previewUrl: z.string().nullable().optional(),
  rejectionReason: z.string().max(300).nullable().optional(),
  reviewerName: z.string().nullable().optional(),
  reviewedAt: z.string().nullable().optional(),
  createdAt: z.string(),
});
export type AdminHallOfFamePhotoRequest = z.infer<
  typeof adminHallOfFamePhotoRequestSchema
>;

export const adminHallOfFamePhotoRequestsQuerySchema = z.strictObject({
  status: hallOfFamePhotoRequestStatusSchema.optional(),
  // HTTP query 值是字符串；A7 直接消费该 schema 时按数字解析，避免各自再写一套。
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

export const adminHallOfFamePhotoRequestsResponseSchema = z.strictObject({
  data: z.array(adminHallOfFamePhotoRequestSchema),
  total: z.number().int().min(0).optional(),
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).optional(),
  permissions: z
    .strictObject({
      canManage: z.boolean().optional(),
      canViewPreview: z.boolean().optional(),
    })
    .optional(),
  message: z.string().optional(),
});

export const hallOfFamePhotoReviewRequestSchema = z.discriminatedUnion(
  "action",
  [
    z.strictObject({
      action: z.literal("approve"),
      expectedRevision: hallOfFameRevisionSchema,
    }),
    z.strictObject({
      action: z.literal("reject"),
      expectedRevision: hallOfFameRevisionSchema,
      reason: z
        .string()
        .trim()
        .min(1, "请填写驳回原因")
        .max(300, "驳回原因最多 300 字"),
    }),
    z.strictObject({
      action: z.literal("undo_approve"),
    }),
  ],
);
export type HallOfFamePhotoReviewRequest = z.infer<
  typeof hallOfFamePhotoReviewRequestSchema
>;

export const adminHallOfFamePhotoReviewResponseSchema = z.strictObject({
  data: z.strictObject({
    request: adminHallOfFamePhotoRequestSchema,
    entry: adminHallOfFameEntrySchema.optional(),
  }),
});

// ---------------------------------------------------------------------------
// 公开端 DTO
// ---------------------------------------------------------------------------

export const publicHallOfFameMilestoneSchema = z.strictObject({
  id: z.string(),
  eventType: hallOfFameMilestoneEventTypeSchema,
  fromLevel: hallOfFameLevelSchema.nullable(),
  toLevel: hallOfFameLevelSchema,
  achievementYear: hallOfFameYearSchema,
  eventYear: hallOfFameYearSchema,
  reason: z.string().max(500),
});
export type PublicHallOfFameMilestone = z.infer<
  typeof publicHallOfFameMilestoneSchema
>;

export const publicHallOfFameNameItemSchema = z.strictObject({
  id: z.string(),
  userId: z.string(),
  displayName: z.string(),
});
export type PublicHallOfFameNameItem = z.infer<
  typeof publicHallOfFameNameItemSchema
>;

export const publicHallOfFameLevelNamesGroupSchema = z
  .strictObject({
    level: hallOfFameLevelSchema,
    name: z.string().optional(),
    totalCount: z.number().int().min(0),
    members: z.array(publicHallOfFameNameItemSchema),
  })
  .refine((value) => value.totalCount === value.members.length, {
    message: "totalCount 必须等于 members.length",
    path: ["totalCount"],
  });
export type PublicHallOfFameLevelNamesGroup = z.infer<
  typeof publicHallOfFameLevelNamesGroupSchema
>;

/** 三级总览固定返回 3 个等级组（含空等级），顺序为一、二、三级。 */
export const publicHallOfFameNamesOverviewSchema = z
  .strictObject({
    levels: z.array(publicHallOfFameLevelNamesGroupSchema),
  })
  .refine(
    (value) =>
      value.levels.map((item) => item.level).join(",") ===
      HALL_OF_FAME_LEVEL_ORDER.join(","),
    {
      message: "levels 必须按 1,2,3 顺序完整返回",
      path: ["levels"],
    },
  );
export type PublicHallOfFameNamesOverview = z.infer<
  typeof publicHallOfFameNamesOverviewSchema
>;

export const publicHallOfFameLevelMemberSchema = z.strictObject({
  id: z.string(),
  userId: z.string(),
  displayName: z.string(),
  memberStatus: hallOfFameMemberStatusSchema,
  tag: z.string().max(120).optional(),
  displayGrade: z.string().max(64).nullable().optional(),
  displayCollege: z.string().max(120).nullable().optional(),
  displayMajor: z.string().max(120).nullable().optional(),
  awardProject: z.string().max(255).nullable().optional(),
  portraitUrl: publicPortraitUrlSchema.nullable().optional(),
  portraitThumbUrl: publicPortraitUrlSchema.nullable().optional(),
  displayOrder: z.number().optional(),
});
export type PublicHallOfFameLevelMember = z.infer<
  typeof publicHallOfFameLevelMemberSchema
>;

export const publicHallOfFameLevelDetailSchema = z
  .strictObject({
    level: hallOfFameLevelSchema,
    name: z.string().optional(),
    description: z.string().optional(),
    counts: z.strictObject({
      total: z.number().int().min(0),
      serving: z.number().int().min(0),
      honorary: z.number().int().min(0),
    }),
    members: z.array(publicHallOfFameLevelMemberSchema),
  })
  .refine(
    (value) =>
      value.counts.total === value.members.length &&
      value.counts.serving ===
        value.members.filter((member) => member.memberStatus === "serving")
          .length &&
      value.counts.honorary ===
        value.members.filter((member) => member.memberStatus === "honorary")
          .length,
    {
      message: "counts 必须与 members 的等级/身份统计一致",
      path: ["counts"],
    },
  );
export type PublicHallOfFameLevelDetail = z.infer<
  typeof publicHallOfFameLevelDetailSchema
>;

export const publicHallOfFameDetailSchema = z.strictObject({
  id: z.string(),
  userId: z.string(),
  userName: z.string(),
  userImage: z.string().nullable(),
  college: z.string().nullable(),
  tag: z.string(),
  bio: z.string(),
  displayOrder: z.number(),
  inductionYear: z.number().int().nullable().optional(),
  level: hallOfFameLevelSchema.nullable().optional(),
  memberStatus: hallOfFameMemberStatusSchema.nullable().optional(),
  displayName: z.string().nullable().optional(),
  displayGrade: z.string().nullable().optional(),
  displayCollege: z.string().nullable().optional(),
  displayMajor: z.string().nullable().optional(),
  awardProject: z.string().nullable().optional(),
  portraitUrl: publicPortraitUrlSchema.nullable().optional(),
  portraitThumbUrl: publicPortraitUrlSchema.nullable().optional(),
  milestones: z.array(publicHallOfFameMilestoneSchema).optional(),
});
export type PublicHallOfFameEntry = z.infer<
  typeof publicHallOfFameDetailSchema
>;

export const publicExperiencePostSchema = z.strictObject({
  id: z.string(),
  userId: z.string(),
  userName: z.string(),
  competitionTitle: z.string(),
  title: z.string(),
  content: z.string(),
  awardLevel: z.string(),
  coverImage: z.string().nullable(),
  publishedAt: z.string(),
});
export type PublicExperiencePost = z.infer<
  typeof publicExperiencePostSchema
>;

export const publicProfileSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  college: z.string().nullable(),
  grade: z.string().nullable().optional(),
  major: z.string().nullable().optional(),
  image: z.string().nullable(),
  hallOfFame: publicHallOfFameDetailSchema,
  experiencePosts: z.array(publicExperiencePostSchema.omit({ content: true }).extend({ excerpt: z.string() })),
});
export type PublicProfile = z.infer<typeof publicProfileSchema>;

export const hallOfFameEntriesResponseSchema = z.strictObject({
  entries: z.array(publicHallOfFameDetailSchema),
});

export const publicProfileResponseSchema = z.strictObject({
  profile: publicProfileSchema,
});

/** 默认 / `view=names` / `view=level&level=1|2|3` 的查询参数。 */
export const hallOfFamePublicViewQuerySchema = z
  .strictObject({
    view: z.enum(["names", "level"]).optional(),
    level: z.string().optional(),
  })
  .refine((value) => value.view === "level" || value.level === undefined, {
    message: "level 只允许与 view=level 同时使用",
    path: ["level"],
  })
  .refine(
    (value) =>
      value.view !== "level" ||
      parseHallOfFameLevelSegment(value.level ?? "") !== null,
    {
      message: "level 只允许精确的 1、2、3",
      path: ["level"],
    },
  );

// ---------------------------------------------------------------------------
// 上传响应
// ---------------------------------------------------------------------------

export const hallPortraitUploadFileSchema = z.strictObject({
  photoKey: z.string().min(1),
  photoThumbKey: z.string().min(1).nullable().optional(),
  previewUrl: z.string().nullable().optional(),
});
export type HallPortraitUploadFile = z.infer<
  typeof hallPortraitUploadFileSchema
>;

export const hallPortraitUploadResponseSchema = z.strictObject({
  files: z.array(hallPortraitUploadFileSchema).min(1).max(1),
});
export type HallPortraitUploadResponse = z.infer<
  typeof hallPortraitUploadResponseSchema
>;

/** 供 A2/A4/A5/A6/A7 复用的等级类型与年份类型。 */
export type { HallOfFameLevel };
export type HallOfFamePhotoMimeType =
  (typeof HALL_OF_FAME_PHOTO_ALLOWED_TYPES)[number];
