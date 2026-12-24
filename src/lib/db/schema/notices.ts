import { boolean, index, pgTable, primaryKey, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { competitions } from "./competitions";
import { noticeDeliveryScopeEnum, noticePriorityEnum, noticeStatusEnum } from "./enums";
import { users } from "./users";

export const competitionNotices = pgTable(
  "competition_notice",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    competitionId: uuid("competition_id").references(() => competitions.id, {
      onDelete: "cascade",
    }),
    title: varchar("title", { length: 255 }).notNull(),
    content: text("content").notNull(),
    contentStorageKey: varchar("content_storage_key", { length: 512 }),
    status: noticeStatusEnum("status").default("draft").notNull(),
    priority: noticePriorityEnum("priority").default("normal").notNull(),
    deliveryScope: noticeDeliveryScopeEnum("delivery_scope")
      .default("competition")
      .notNull(),
    allowPopup: boolean("allow_popup").default(false).notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    updatedBy: uuid("updated_by").references(() => users.id, {
      onDelete: "set null",
    }),
    updatedByKind: varchar("updated_by_kind", {
      length: 16,
      enum: ["user", "system", "unknown"],
    })
      .default("unknown")
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    competitionIdx: index("competition_notice_competition_idx").on(table.competitionId),
    statusUpdatedAtIdx: index("competition_notice_status_updated_idx").on(
      table.status,
      table.updatedAt,
    ),
  }),
);

export const noticeReadStates = pgTable(
  "notice_read_state",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    noticeId: uuid("notice_id")
      .notNull()
      .references(() => competitionNotices.id, { onDelete: "cascade" }),
    readAt: timestamp("read_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userId, table.noticeId] }),
    userReadAtIdx: index("notice_read_state_user_read_at_idx").on(
      table.userId,
      table.readAt,
    ),
  }),
);
