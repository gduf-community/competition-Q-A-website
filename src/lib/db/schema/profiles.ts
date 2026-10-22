import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { users } from "./users";
import { awardStatusEnum, experiencePostStatusEnum, genderEnum, hallOfFameStatusEnum, inSchoolStatusEnum } from "./enums";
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
    awardLevel: varchar("award_level", { length: 120 }),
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
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    awardUserUnique: uniqueIndex(
      "award_certificate_member_award_user_unique",
    ).on(table.awardCertificateId, table.userId),
    awardIdx: index("award_certificate_member_award_idx").on(
      table.awardCertificateId,
    ),
    userIdx: index("award_certificate_member_user_idx").on(table.userId),
  }),
);
