import { z } from "zod";

const URL_MAX_LENGTH = 2048;

function isHttpsUrl(value: string) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const INTERNAL_UPLOAD_PREFIXES = [
  "/api/uploads?key=",
  "api/uploads?key=",
  "uploads/",
  "/uploads/",
];

function isInternalUploadRef(value: string) {
  return INTERNAL_UPLOAD_PREFIXES.some((prefix) => value.startsWith(prefix));
}

/**
 * 外部链接（如报名链接）：仅接受 https。
 * 注意：zod 原生 `.url()` 会放行 `javascript:` 等危险协议，因此这里显式校验协议。
 */
export const httpsUrlSchema = z
  .string()
  .trim()
  .max(URL_MAX_LENGTH)
  .refine(isHttpsUrl, { message: "必须是以 https:// 开头的合法链接。" });

/** 图片地址：仅接受站内上传引用（/api/uploads?key=...）或 https 链接。 */
export const imageUrlSchema = z
  .string()
  .trim()
  .max(URL_MAX_LENGTH)
  .refine((value) => isInternalUploadRef(value) || isHttpsUrl(value), {
    message: "图片地址必须来自站内上传或 https 链接。",
  });

const isoDatetimeSchema = z
  .string()
  .trim()
  .refine((value) => !Number.isNaN(new Date(value).getTime()), {
    message: "时间格式不合法，需为 ISO 8601。",
  });

/** 空字符串按 NULL 处理（数据库规范：可选字段无值时统一存 NULL）。 */
const emptyStringToNull = (value: unknown) => (value === "" ? null : value);

const nullableImageUrl = z
  .preprocess(emptyStringToNull, imageUrlSchema.nullable())
  .optional();

const nullableHttpsUrl = z
  .preprocess(emptyStringToNull, httpsUrlSchema.nullable())
  .optional();

const nullableIsoDatetime = z
  .preprocess(emptyStringToNull, isoDatetimeSchema.nullable())
  .optional();

const nullableEventLocation = z
  .preprocess(
    emptyStringToNull,
    z.string().trim().max(255).nullable(),
  )
  .optional();

const titleSchema = z
  .string()
  .trim()
  .min(1, "标题不能为空")
  .max(300, "标题最长 300 字符");

const contentSchema = z.string().max(80_000, "正文过长").optional();

const coverImagesSchema = z.array(imageUrlSchema).max(20).optional();

const baseContentFields = {
  title: titleSchema,
  content: contentSchema,
  coverImage: nullableImageUrl,
  coverImages: coverImagesSchema,
};

const recruitmentSchema = z.object({
  contentType: z.literal("recruitment"),
  ...baseContentFields,
  recruitmentStartAt: nullableIsoDatetime,
  recruitmentEndAt: nullableIsoDatetime,
  registrationUrl: nullableHttpsUrl,
});

const activitySchema = z.object({
  contentType: z.literal("activity"),
  ...baseContentFields,
  eventStartAt: nullableIsoDatetime,
  eventEndAt: nullableIsoDatetime,
  eventLocation: nullableEventLocation,
});

const announcementSchema = z.object({
  contentType: z.literal("announcement"),
  ...baseContentFields,
});

const eventSummarySchema = z.object({
  contentType: z.literal("event_summary"),
  ...baseContentFields,
});

export const createClubContentSchema = z.discriminatedUnion("contentType", [
  recruitmentSchema,
  activitySchema,
  announcementSchema,
  eventSummarySchema,
]);

export type CreateClubContentBody = z.infer<typeof createClubContentSchema>;

/**
 * 编辑内容：contentType 创建后不可变更，故不在此校验范围内；
 * 所有字段可选，字段级校验规则与创建时一致。
 */
export const updateClubContentSchema = z
  .object({
    title: titleSchema.optional(),
    content: contentSchema,
    coverImage: nullableImageUrl,
    coverImages: coverImagesSchema,
    recruitmentStartAt: nullableIsoDatetime,
    recruitmentEndAt: nullableIsoDatetime,
    registrationUrl: nullableHttpsUrl,
    eventStartAt: nullableIsoDatetime,
    eventEndAt: nullableIsoDatetime,
    eventLocation: nullableEventLocation,
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: "没有可更新的字段。",
  });

export const reviewActionSchema = z
  .object({
    action: z.enum(["approve", "reject"]),
    comment: z.string().trim().max(1000).optional(),
  })
  .refine((body) => body.action !== "reject" || Boolean(body.comment), {
    message: "驳回时必须填写原因。",
    path: ["comment"],
  });

export const upsertContactSchema = z.object({
  contactType: z.enum([
    "advisor",
    "student_lead",
    "email",
    "wechat",
    "qq_group",
  ]),
  label: z.string().trim().max(120).optional().nullable(),
  value: z.string().trim().min(1).max(300),
  displayOrder: z.number().int().min(0).optional(),
});

export const upsertContactsSchema = z.array(upsertContactSchema).max(50);

export const createClubSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]{2,128}$/, "slug 仅支持小写字母、数字与短横线"),
  name: z.string().trim().min(1).max(200),
  shortName: z.string().trim().max(100).optional().nullable(),
  slogan: z.string().trim().max(300).optional().nullable(),
  description: z.string().max(80_000).optional(),
  coverImage: nullableImageUrl,
  themeColor: z.string().trim().max(120).optional().nullable(),
  logoUrl: nullableImageUrl,
  focusAreas: z.array(z.string().trim().max(60)).max(30).optional(),
  joinGuide: z.string().trim().max(2000).optional().nullable(),
  isActive: z.boolean().optional(),
  displayOrder: z.number().int().min(0).optional(),
});

export const updateClubSchema = createClubSchema
  .omit({ slug: true })
  .partial()
  .refine((body) => Object.keys(body).length > 0, {
    message: "没有可更新的字段。",
  });

export const bindClubAdminSchema = z.object({
  userId: z.string().uuid(),
});
