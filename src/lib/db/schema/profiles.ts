import { boolean, index, integer, jsonb, pgTable, smallint, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { users } from "./users";
import { awardMemberStatusEnum, awardStatusEnum, experiencePostStatusEnum, genderEnum, hallOfFameMemberStatusEnum, hallOfFameMilestoneEventTypeEnum, hallOfFamePhotoRequestStatusEnum, hallOfFameStatusEnum, inSchoolStatusEnum } from "./enums";
import { sql } from "drizzle-orm";

// Only explicitly published directory entries may link a team card to an account.
export const siteTeamMembers = pgTable("site_team_member", {
  memberKey: varchar("member_key", { length: 64 }).primaryKey(),
  userId: uuid("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
  acceptsMessages: boolean("accepts_messages").notNull().default(false),
});

export const userProfiles = pgTable("user_profile", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  nickname: varchar("nickname", { length: 100 }),
  gender: genderEnum("gender"),
  birthday: timestamp("birthday", { mode: "date" }),
  schoolName: varchar("school_name", { length: 200 }),
  department: varchar("department", { length: 120 }),
  enrollmentYear: integer("enrollment_year"),
  educationLevel: varchar("education_level", { length: 64 }),
  inSchoolStatus: inSchoolStatusEnum("in_school_status"),
  publicBio: text("public_bio"),
  skillTags: jsonb("skill_tags")
    .$type<string[]>()
    .default(sql`'[]'::jsonb`)
    .notNull(),
  publicShowAvatar: boolean("public_show_avatar").default(true).notNull(),
  publicShowCollegeMajor: boolean("public_show_college_major")
    .default(true)
    .notNull(),
  publicShowTitles: boolean("public_show_titles").default(true).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const experiencePosts = pgTable(
  "experience_post",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    competitionId: varchar("competition_id", { length: 64 }),
    competitionTitle: varchar("competition_title", { length: 300 }),
    title: varchar("title", { length: 300 }).notNull(),
    content: text("content").notNull().default(""),
    contentStorageKey: varchar("content_storage_key", { length: 512 }),
    awardLevel: varchar("award_level", { length: 120 }),
    coverImage: text("cover_image"),
    status: experiencePostStatusEnum("status").notNull().default("draft"),
    reviewerId: uuid("reviewer_id"),
    reviewComment: text("review_comment"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    userIdx: index("experience_post_user_idx").on(table.userId),
    statusIdx: index("experience_post_status_idx").on(table.status),
  }),
);

export const hallOfFameEntries = pgTable(
  "hall_of_fame_entry",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tag: varchar("tag", { length: 120 }).notNull(),
    bio: text("bio").notNull().default(""),
    adminBio: text("admin_bio"),
    status: hallOfFameStatusEnum("status").notNull().default("candidate"),
    displayOrder: integer("display_order").default(0).notNull(),
    level: smallint("level"),
    memberStatus: hallOfFameMemberStatusEnum("member_status"),
    displayName: varchar("display_name", { length: 100 }),
    displayGrade: varchar("display_grade", { length: 64 }),
    displayCollege: varchar("display_college", { length: 120 }),
    displayMajor: varchar("display_major", { length: 120 }),
    memberNumber: varchar("member_number", { length: 9 }),
    awardProject: varchar("award_project", { length: 255 }),
    portraitKey: varchar("portrait_key", { length: 512 }),
    portraitThumbKey: varchar("portrait_thumb_key", { length: 512 }),
    pendingPortraitKey: varchar("pending_portrait_key", { length: 512 }),
    pendingPortraitThumbKey: varchar("pending_portrait_thumb_key", {
      length: 512,
    }),
    publicConsentAt: timestamp("public_consent_at", { withTimezone: true }),
    revision: integer("revision").default(0).notNull(),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    userIdx: index("hall_of_fame_entry_user_idx").on(table.userId),
    // 与 0039 的 SQL 一致：每用户最多一条成员记录。
    userUnique: uniqueIndex("hall_of_fame_entry_user_unique").on(table.userId),
    statusIdx: index("hall_of_fame_entry_status_idx").on(table.status),
  }),
);

export const hallOfFameMilestones = pgTable(
  "hall_of_fame_milestone",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    entryId: uuid("entry_id")
      .notNull()
      .references(() => hallOfFameEntries.id, { onDelete: "restrict" }),
    eventType: hallOfFameMilestoneEventTypeEnum("event_type").notNull(),
    fromLevel: smallint("from_level"),
    toLevel: smallint("to_level").notNull(),
    achievementYear: smallint("achievement_year").notNull(),
    eventYear: smallint("event_year").notNull(),
    reason: varchar("reason", { length: 500 }).notNull(),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    entryOrderIdx: index("hall_of_fame_milestone_entry_order_idx").on(
      table.entryId,
      table.eventYear,
      table.createdAt,
      table.id,
    ),
  }),
);

export const hallOfFamePhotoRequests = pgTable(
  "hall_of_fame_photo_request",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    entryId: uuid("entry_id")
      .notNull()
      .references(() => hallOfFameEntries.id, { onDelete: "restrict" }),
    applicantId: uuid("applicant_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    photoKey: varchar("photo_key", { length: 512 }).notNull(),
    photoThumbKey: varchar("photo_thumb_key", { length: 512 }),
    status: hallOfFamePhotoRequestStatusEnum("status")
      .notNull()
      .default("pending"),
    expectedRevision: integer("expected_revision").notNull(),
    // 申请类型在提交时固定，避免成员发布后被误标为“换照申请”。
    requestKind: varchar("request_kind", { length: 16 }).notNull().default("initial"),
    // active 换照通过时保存旧正式照片，供“撤销误通过”恢复。
    restorePhotoKey: varchar("restore_photo_key", { length: 512 }),
    restorePhotoThumbKey: varchar("restore_photo_thumb_key", { length: 512 }),
    reviewerId: uuid("reviewer_id").references(() => users.id, {
      onDelete: "set null",
    }),
    reviewComment: text("review_comment"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    entryCreatedIdx: index("hall_of_fame_photo_request_entry_created_idx").on(
      table.entryId,
      table.createdAt.desc(),
      table.id,
    ),
    statusCreatedIdx: index("hall_of_fame_photo_request_status_created_idx").on(
      table.status,
      table.createdAt.desc(),
    ),
    // 每成员最多一条 pending 申请；其余状态不占位。
    pendingUnique: uniqueIndex("hall_of_fame_photo_request_pending_unique")
      .on(table.entryId)
      .where(sql`${table.status} = 'pending'`),
  }),
);

export const hallOfFameAuditLogs = pgTable(
  "hall_of_fame_audit_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    actorId: uuid("actor_id"),
    entryId: uuid("entry_id").references(() => hallOfFameEntries.id, {
      onDelete: "set null",
    }),
    // 归属用户快照；不设外键，条目/用户删除后仍可追溯。
    entryUserId: uuid("entry_user_id").notNull(),
    action: varchar("action", { length: 64 }).notNull(),
    before: jsonb("before").$type<Record<string, unknown> | null>(),
    after: jsonb("after").$type<Record<string, unknown> | null>(),
    photoRequestId: uuid("photo_request_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    entryCreatedIdx: index("hall_of_fame_audit_log_entry_created_idx").on(
      table.entryId,
      table.createdAt.desc(),
      table.id,
    ),
    entryUserCreatedIdx: index(
      "hall_of_fame_audit_log_entry_user_created_idx",
    ).on(table.entryUserId, table.createdAt.desc(), table.id),
    createdIdx: index("hall_of_fame_audit_log_created_idx").on(
      table.createdAt.desc(),
    ),
  }),
);

export const awardCertificates = pgTable(
  "award_certificate",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    competitionId: varchar("competition_id", { length: 64 }).notNull(),
    competitionTitle: varchar("competition_title", { length: 300 }).notNull(),
    awardScope: varchar("award_scope", { length: 120 })
      .notNull()
      .default("其他"),
    awardLevel: varchar("award_level", { length: 120 })
      .notNull()
      .default("其他"),
    // 获奖等级展示文案（选填）：填写后优先用于展示，留空则回退到「范围+等级」组合结果。
    awardLevelText: varchar("award_level_text", { length: 120 }),
    // 获奖年份（整形，选填）：历史上传的奖状为 NULL。
    awardYear: integer("award_year"),
    imageUrl: text("image_url").notNull(),
    imageThumbUrl: text("image_thumb_url"),
    imageLargeUrl: text("image_large_url"),
    status: awardStatusEnum("status").notNull().default("pending"),
    showOnHomepage: boolean("show_on_homepage").default(false).notNull(),
    reviewerId: uuid("reviewer_id"),
    reviewComment: text("review_comment"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    displayOrder: integer("display_order").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    userIdx: index("award_certificate_user_idx").on(table.userId),
    competitionIdx: index("award_certificate_competition_idx").on(
      table.competitionId,
    ),
    statusIdx: index("award_certificate_status_idx").on(table.status),
    homepageShowcaseIdx: index("award_certificate_homepage_showcase_idx").on(
      table.status,
      table.showOnHomepage,
      table.displayOrder,
      table.createdAt,
    ),
  }),
);

export const awardCertificateMembers = pgTable(
  "award_certificate_member",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    awardCertificateId: uuid("award_certificate_id")
      .notNull()
      .references(() => awardCertificates.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    addedBy: uuid("added_by").references(() => users.id, {
      onDelete: "set null",
    }),
    // 成员核验状态：上传/添加时为 pending；管理员批准奖状时整体转为 verified；
    // 移除采用软删除（removed），保留审计且允许之后重新关联。
    status: awardMemberStatusEnum("status").notNull().default("pending"),
    // 关联来源：upload = 上传者本人行，owner_added = 上传者添加的协作成员。
    source: varchar("source", { length: 32 })
      .notNull()
      .default("upload")
      .$type<"upload" | "owner_added">(),
    verifiedBy: uuid("verified_by").references(() => users.id, {
      onDelete: "set null",
    }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    // 部分唯一索引：removed 行不占位，同一成员被移除后可重新关联（reactivate）。
    awardUserUnique: uniqueIndex(
      "award_certificate_member_award_user_unique",
    )
      .on(table.awardCertificateId, table.userId)
      .where(sql`${table.status} <> 'removed'`),
    awardIdx: index("award_certificate_member_award_idx").on(
      table.awardCertificateId,
    ),
    userIdx: index("award_certificate_member_user_idx").on(table.userId),
  }),
);
