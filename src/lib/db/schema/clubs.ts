import { index, integer, jsonb, pgTable, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { users } from "./users";
import { clubContactTypeEnum, clubContentStatusEnum, clubContentTypeEnum } from "./enums";
import { sql } from "drizzle-orm";

/** 社团内容表：招新推文、活动宣发、社团公告、活动总结 */
export const clubContents = pgTable(
  "club_content",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clubSlug: varchar("club_slug", { length: 128 }).notNull(),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    contentType: clubContentTypeEnum("content_type").notNull(),
    title: varchar("title", { length: 300 }).notNull(),
    content: text("content").notNull().default(""),
    contentStorageKey: varchar("content_storage_key", { length: 512 }),
    coverImage: text("cover_image"),
    coverImagesJson: jsonb("cover_images_json")
      .$type<string[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    status: clubContentStatusEnum("status").notNull().default("draft"),
    revision: integer("revision").notNull().default(1),
    creationHash: varchar("creation_hash", { length: 64 }),
    // 招新推文专属字段
    recruitmentStartAt: timestamp("recruitment_start_at", {
      withTimezone: true,
    }),
    recruitmentEndAt: timestamp("recruitment_end_at", { withTimezone: true }),
    registrationUrl: text("registration_url"),
    // 活动宣发专属字段
    eventStartAt: timestamp("event_start_at", { withTimezone: true }),
    eventEndAt: timestamp("event_end_at", { withTimezone: true }),
    eventLocation: varchar("event_location", { length: 255 }),
    // 审核相关
    reviewerId: uuid("reviewer_id").references(() => users.id, {
      onDelete: "set null",
    }),
    reviewComment: text("review_comment"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    clubTypeIdx: index("club_content_club_type_idx").on(
      table.clubSlug,
      table.contentType,
    ),
    statusIdx: index("club_content_status_idx").on(table.status),
    clubStatusIdx: index("club_content_club_status_idx").on(
      table.clubSlug,
      table.status,
    ),
    authorIdx: index("club_content_author_idx").on(table.authorId),
    publishedIdx: index("club_content_published_idx").on(
      table.status,
      table.publishedAt,
    ),
    // 前台查询已发布内容（部分索引）
    clubStatusPubIdx: index("club_content_club_status_pub_idx")
      .on(table.clubSlug, table.status, table.publishedAt)
      .where(sql`${table.status} = 'published'`),
    // 后台按类型+状态筛选
    typeStatusIdx: index("club_content_type_status_idx").on(
      table.contentType,
      table.status,
    ),
  }),
);

/** 社团联系方式表：可维护的动态联系方式 */
export const clubContacts = pgTable(
  "club_contact",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clubSlug: varchar("club_slug", { length: 128 }).notNull(),
    contactType: clubContactTypeEnum("contact_type").notNull(),
    label: varchar("label", { length: 120 }),
    value: varchar("value", { length: 300 }).notNull(),
    displayOrder: integer("display_order").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    clubIdx: index("club_contact_club_idx").on(table.clubSlug),
  }),
);

/**
 * 内容操作日志表：所有写操作均需记录。
 * operator_id 使用 ON DELETE SET NULL 确保删除用户后审计证据不丢失；
 * operator_name 为操作时的快照，永久保留。
 */
export const clubContentLogs = pgTable(
  "club_content_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    contentId: uuid("content_id").references(() => clubContents.id, {
      onDelete: "set null",
    }),
    operatorId: uuid("operator_id").references(() => users.id, {
      onDelete: "set null",
    }),
    operatorName: varchar("operator_name", { length: 120 }),
    action: varchar("action", { length: 64 }).notNull(),
    oldStatus: varchar("old_status", { length: 64 }),
    newStatus: varchar("new_status", { length: 64 }),
    oldRevision: integer("old_revision"),
    newRevision: integer("new_revision"),
    description: text("description"),
    ipAddress: varchar("ip_address", { length: 45 }),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    contentIdx: index("club_content_logs_content_idx").on(table.contentId),
    operatorIdx: index("club_content_logs_operator_idx").on(table.operatorId),
  }),
);
