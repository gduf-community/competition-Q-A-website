import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { users } from "./users";
import { awardMemberStatusEnum, awardStatusEnum, experiencePostStatusEnum, genderEnum, hallOfFameStatusEnum, inSchoolStatusEnum } from "./enums";
import { sql } from "drizzle-orm";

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
    statusIdx: index("hall_of_fame_entry_status_idx").on(table.status),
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
