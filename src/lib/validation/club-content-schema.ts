import { z } from "zod";

import type { ClubContentType } from "@/lib/types";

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
  commandId: z.uuid().optional(),
  title: titleSchema,
  content: contentSchema,
  coverImage: imageUrlSchema.min(1, "必须上传封面。"),
  coverImages: coverImagesSchema,
};

/**
 * 校验时间窗口的开始不晚于结束。
 * 数据库层已有同名 CHECK 约束（见 0025_add_club_module.sql），
 * 但校验必须前移到 Zod：一是尽早给出可读的中文错误提示，
 * 二是避免不合法请求先落库触发 CHECK 约束报错、污染事务与日志。
 */
function refineTimeWindow<S extends z.ZodObject<z.ZodRawShape>>(
  schema: S,
  startKey: string,
  endKey: string,
  message: string,
) {
  return schema.refine(
    (body) => {
      const record = body as Record<string, unknown>;
      const start = record[startKey];
      const end = record[endKey];
      if (typeof start !== "string" || typeof end !== "string" || !start || !end) {
        return true;
      }
      return new Date(start).getTime() <= new Date(end).getTime();
    },
    { message, path: [endKey] },
  );
}

/** PATCH 时合并请求体与数据库现有值后校验时间窗口。 */
export function assertMergedRecruitmentTimeWindow(
  existing: { recruitmentStartAt: Date | null; recruitmentEndAt: Date | null },
  patch: {
    recruitmentStartAt?: string | null;
    recruitmentEndAt?: string | null;
  },
) {
  const start =
    patch.recruitmentStartAt !== undefined
      ? patch.recruitmentStartAt
      : existing.recruitmentStartAt?.toISOString() ?? null;
  const end =
    patch.recruitmentEndAt !== undefined
      ? patch.recruitmentEndAt
      : existing.recruitmentEndAt?.toISOString() ?? null;
  if (start && end && new Date(start).getTime() > new Date(end).getTime()) {
    throw new z.ZodError([
      {
        code: "custom",
        message: "招新开始时间不能晚于结束时间。",
        path: ["recruitmentEndAt"],
      },
    ]);
  }
}

export function assertMergedActivityTimeWindow(
  existing: { eventStartAt: Date | null; eventEndAt: Date | null },
  patch: {
    eventStartAt?: string | null;
    eventEndAt?: string | null;
  },
) {
  const start =
    patch.eventStartAt !== undefined
      ? patch.eventStartAt
      : existing.eventStartAt?.toISOString() ?? null;
  const end =
    patch.eventEndAt !== undefined
      ? patch.eventEndAt
      : existing.eventEndAt?.toISOString() ?? null;
  if (start && end && new Date(start).getTime() > new Date(end).getTime()) {
    throw new z.ZodError([
      {
        code: "custom",
        message: "活动开始时间不能晚于结束时间。",
        path: ["eventEndAt"],
      },
    ]);
  }
}

const recruitmentSchema = refineTimeWindow(
  z.object({
    contentType: z.literal("recruitment"),
    ...baseContentFields,
    recruitmentStartAt: nullableIsoDatetime,
    recruitmentEndAt: nullableIsoDatetime,
    registrationUrl: nullableHttpsUrl,
  }).strict(),
  "recruitmentStartAt",
  "recruitmentEndAt",
  "招新开始时间不能晚于结束时间。",
);

const activitySchema = refineTimeWindow(
  z.object({
    contentType: z.literal("activity"),
    ...baseContentFields,
    eventStartAt: nullableIsoDatetime,
    eventEndAt: nullableIsoDatetime,
    eventLocation: nullableEventLocation,
  }).strict(),
  "eventStartAt",
  "eventEndAt",
  "活动开始时间不能晚于结束时间。",
);

const announcementSchema = z.object({
  contentType: z.literal("announcement"),
  ...baseContentFields,
}).strict();

const eventSummarySchema = z.object({
  contentType: z.literal("event_summary"),
  ...baseContentFields,
}).strict();

export const createClubContentSchema = z.discriminatedUnion("contentType", [
  recruitmentSchema,
  activitySchema,
  announcementSchema,
  eventSummarySchema,
]);

export type CreateClubContentBody = z.infer<typeof createClubContentSchema>;

/**
 * 编辑内容：contentType 创建后不可变更。
 * 此前所有类型专属字段共用同一个 Schema，导致公告/往期活动内容也能写入
 * 招新专属的 recruitmentStartAt/registrationUrl，或活动专属的 eventStartAt 等，
 * Repository 会不加区分地保存这些无效组合。
 * 现按内容类型拆分为四个 `.strict()` 局部 Schema，多余的专属字段会被直接拒绝；
 * 调用方需先读取现有内容的 contentType，再通过 getUpdateClubContentSchema 选取对应 Schema。
 */
const baseUpdateFields = {
  expectedRevision: z.number().int().positive(),
  title: titleSchema.optional(),
  content: contentSchema,
  coverImage: imageUrlSchema.min(1, "封面不可清空。").optional(),
  coverImages: coverImagesSchema,
};

const recruitmentUpdateShape = z.object({
  ...baseUpdateFields,
  recruitmentStartAt: nullableIsoDatetime,
  recruitmentEndAt: nullableIsoDatetime,
  registrationUrl: nullableHttpsUrl,
}).strict();
export const updateRecruitmentContentSchema = refineTimeWindow(
  recruitmentUpdateShape,
  "recruitmentStartAt",
  "recruitmentEndAt",
  "招新开始时间不能晚于结束时间。",
).refine((body: z.infer<typeof recruitmentUpdateShape>) => Object.keys(body).length > 0, {
  message: "没有可更新的字段。",
});

const activityUpdateShape = z.object({
  ...baseUpdateFields,
  eventStartAt: nullableIsoDatetime,
  eventEndAt: nullableIsoDatetime,
  eventLocation: nullableEventLocation,
}).strict();
export const updateActivityContentSchema = refineTimeWindow(
  activityUpdateShape,
  "eventStartAt",
  "eventEndAt",
  "活动开始时间不能晚于结束时间。",
).refine((body: z.infer<typeof activityUpdateShape>) => Object.keys(body).length > 0, {
  message: "没有可更新的字段。",
});

export const updateAnnouncementContentSchema = z
  .object({ ...baseUpdateFields })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "没有可更新的字段。",
  });

export const updateEventSummaryContentSchema = z
  .object({ ...baseUpdateFields })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "没有可更新的字段。",
  });

/** 根据现有内容的 contentType 选取对应的更新 Schema，拒绝其它类型的专属字段。 */
export function getUpdateClubContentSchema(contentType: ClubContentType) {
  switch (contentType) {
    case "recruitment":
      return updateRecruitmentContentSchema;
    case "activity":
      return updateActivityContentSchema;
    case "announcement":
      return updateAnnouncementContentSchema;
    case "event_summary":
      return updateEventSummaryContentSchema;
    default: {
      const exhaustiveCheck: never = contentType;
      throw new Error(`未知的社团内容类型：${exhaustiveCheck}`);
    }
  }
}

export type UpdateClubContentBody =
  | z.infer<typeof updateRecruitmentContentSchema>
  | z.infer<typeof updateActivityContentSchema>
  | z.infer<typeof updateAnnouncementContentSchema>
  | z.infer<typeof updateEventSummaryContentSchema>;

export const clubContentCommandSchema = z.object({ expectedRevision: z.number().int().positive() }).strict();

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

export const bindClubAdminSchema = z.object({
  email: z.string().trim().email().max(320),
});
