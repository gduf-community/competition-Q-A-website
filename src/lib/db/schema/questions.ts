import { boolean, index, integer, jsonb, pgTable, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { competitions } from "./competitions";
import { users } from "./users";
import { questionStatusEnum } from "./enums";
import { sql } from "drizzle-orm";

export const questions = pgTable(
  "question",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id, { onDelete: "cascade" }),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 255 }).notNull(),
    body: text("body").notNull(),
    searchText: jsonb("search_text").$type<Record<string, unknown>>(),
    status: questionStatusEnum("status").default("open").notNull(),
    isPinned: boolean("is_pinned").default(false).notNull(),
    answerCount: integer("answer_count").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    competitionStatusIdx: index("question_competition_status_idx").on(
      table.competitionId,
      table.status,
    ),
    competitionPinnedCreatedIdx: index(
      "question_competition_pinned_created_idx",
    ).on(table.competitionId, table.isPinned, table.createdAt),
    authorIdx: index("question_author_idx").on(table.authorId),
    searchMissingIdx: index("question_search_missing_idx").on(table.competitionId, table.id).where(sql`${table.searchText} IS NULL`),
    searchTitleExactIdx: index("question_search_title_exact_idx").on(sql`md5(COALESCE(${table.searchText} #>> '{fields,title,exact}', '') COLLATE "C")`),
    searchBodyExactIdx: index("question_search_body_exact_idx").on(sql`md5(COALESCE(${table.searchText} #>> '{fields,body,exact}', '') COLLATE "C")`),
    searchTitleFuzzyIdx: index("question_search_title_fuzzy_idx").using("gin", sql`(COALESCE(${table.searchText} #>> '{fields,title,fuzzy}', '') COLLATE "C") gin_trgm_ops`),
    searchBodyFuzzyIdx: index("question_search_body_fuzzy_idx").using("gin", sql`(COALESCE(${table.searchText} #>> '{fields,body,fuzzy}', '') COLLATE "C") gin_trgm_ops`),
  }),
);

export const answers = pgTable(
  "answer",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    questionId: uuid("question_id")
      .notNull()
      .references(() => questions.id, { onDelete: "cascade" }),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    isAccepted: boolean("is_accepted").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    questionIdx: index("answer_question_idx").on(table.questionId),
    authorIdx: index("answer_author_idx").on(table.authorId),
  }),
);

export const questionComments = pgTable(
  "question_comment",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    questionId: uuid("question_id")
      .notNull()
      .references(() => questions.id, { onDelete: "cascade" }),
    answerId: uuid("answer_id").references(() => answers.id, {
      onDelete: "cascade",
    }),
    parentId: uuid("parent_id"),
    depth: integer("depth").default(0).notNull(),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    questionIdx: index("question_comment_question_idx").on(table.questionId),
    parentIdx: index("question_comment_parent_idx").on(table.parentId),
  }),
);
