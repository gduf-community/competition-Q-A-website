import { type AnyPgColumn, bigint, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { attachmentVisibilityEnum, competitionCtaTypeEnum, competitionRecognitionEnum, competitionStatusEnum, registrationModeEnum, userRoleEnum } from "./enums";
import { sql } from "drizzle-orm";
import { users } from "./users";

export const publicPortalGenerations = pgTable("public_portal_generation", {
  resource: varchar("resource", { length: 32 }).primaryKey(),
  revision: bigint("revision", { mode: "bigint" }).default(sql`0`).notNull(),
});

export const richTextAssetProjections = pgTable("rich_text_asset_projection", {
  contentStorageKey: varchar("content_storage_key", { length: 512 }).primaryKey(),
  imageKeys: text("image_keys").array().notNull(),
}, table => ({ imageKeysIdx: index("rich_text_asset_projection_keys_idx").using("gin", table.imageKeys) }));

export const competitions = pgTable(
  "competition",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    slug: varchar("slug", { length: 128 }).notNull(),
    title: varchar("title", { length: 255 }).notNull(),
    category: varchar("category", { length: 120 }).notNull(),
    competitionYear: integer("competition_year").default(2026).notNull(),
    recognition: competitionRecognitionEnum("recognition")
      .default("unlisted")
      .notNull(),
    status: competitionStatusEnum("status").default("draft").notNull(),
    summary: text("summary").notNull(),
    department: varchar("department", { length: 120 }).notNull(),
    searchText: jsonb("search_text").$type<Record<string, unknown>>(),
    registrationMode: registrationModeEnum("registration_mode")
      .default("individual")
      .notNull(),
    maxTeamSize: integer("max_team_size").default(1).notNull(),
    minTeamSize: integer("min_team_size").default(2).notNull(),
    maxAdvisors: integer("max_advisors").default(2).notNull(),
    advisorsRequired: boolean("advisors_required").default(false).notNull(),
    registrationStartAt: timestamp("registration_start_at", { withTimezone: true }),
    registrationEndAt: timestamp("registration_end_at", { withTimezone: true }),
    eventStartAt: timestamp("event_start_at", { withTimezone: true }),
    eventEndAt: timestamp("event_end_at", { withTimezone: true }),
    location: varchar("location", { length: 255 }),
    coverLabel: varchar("cover_label", { length: 120 }),
    description: text("description"),
    descriptionStorageKey: varchar("description_storage_key", { length: 512 }),
    highlightsJson: jsonb("highlights_json")
      .$type<string[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    subTracksJson: jsonb("sub_tracks_json")
      .$type<string[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    timelineJson: jsonb("timeline_json")
      .$type<Array<{ label: string; date: string; description: string }>>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    relatedQuestionsJson: jsonb("related_questions_json")
      .$type<string[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    officialUrl: varchar("official_url", { length: 512 }),
    wechatArticleUrl: varchar("wechat_article_url", { length: 512 }),
    ctaType: competitionCtaTypeEnum("cta_type")
      .default("internal_only")
      .notNull(),
    ctaLabelOverride: varchar("cta_label_override", { length: 120 }),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    slugUnique: uniqueIndex("competition_slug_unique").on(table.slug),
    statusIdx: index("competition_status_idx").on(table.status),
    searchMissingIdx: index("competition_search_missing_idx").on(table.competitionYear, table.id).where(sql`${table.searchText} IS NULL`),
    publicRegistrationBoundaryIdx: index("competition_public_registration_boundary_idx").on(table.registrationEndAt).where(sql`${table.status} NOT IN ('draft','archived')`),
    publicEventBoundaryIdx: index("competition_public_event_boundary_idx").on(table.eventEndAt).where(sql`${table.status} NOT IN ('draft','archived')`),
    searchTitleExactIdx: index("competition_search_title_exact_idx").on(sql`md5(COALESCE(${table.searchText} #>> '{fields,title,exact}', '') COLLATE "C")`),
    searchCategoryExactIdx: index("competition_search_category_exact_idx").on(sql`md5(COALESCE(${table.searchText} #>> '{fields,category,exact}', '') COLLATE "C")`),
    searchDepartmentExactIdx: index("competition_search_department_exact_idx").on(sql`md5(COALESCE(${table.searchText} #>> '{fields,department,exact}', '') COLLATE "C")`),
    searchTitleFuzzyIdx: index("competition_search_title_fuzzy_idx").using("gin", sql`(COALESCE(${table.searchText} #>> '{fields,title,fuzzy}', '') COLLATE "C") gin_trgm_ops`),
    searchCategoryFuzzyIdx: index("competition_search_category_fuzzy_idx").using("gin", sql`(COALESCE(${table.searchText} #>> '{fields,category,fuzzy}', '') COLLATE "C") gin_trgm_ops`),
    searchDepartmentFuzzyIdx: index("competition_search_department_fuzzy_idx").using("gin", sql`(COALESCE(${table.searchText} #>> '{fields,department,fuzzy}', '') COLLATE "C") gin_trgm_ops`),
  }),
);

export const competitionStatusLogs = pgTable(
  "competition_status_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id, { onDelete: "cascade" }),
    fromStatus: competitionStatusEnum("from_status").notNull(),
    toStatus: competitionStatusEnum("to_status").notNull(),
    operatorUserId: uuid("operator_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    operatorRole: userRoleEnum("operator_role").notNull(),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    competitionCreatedAtIdx: index("competition_status_log_competition_created_idx").on(
      table.competitionId,
      table.createdAt,
    ),
  }),
);

export const competitionAttachments = pgTable(
  "competition_attachment",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 255 }).notNull(),
    storageKey: varchar("storage_key", { length: 512 }).notNull(),
    mimeType: varchar("mime_type", { length: 128 }),
    sizeBytes: integer("size_bytes"),
    visibility: attachmentVisibilityEnum("visibility")
      .default("public")
      .notNull(),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    competitionIdx: index("competition_attachment_competition_idx").on(
      table.competitionId,
    ),
    competitionCreatedAtIdx: index(
      "competition_attachment_competition_created_idx",
    ).on(table.competitionId, table.createdAt),
  }),
);

export const competitionFaqs = pgTable(
  "competition_faq",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id, { onDelete: "cascade" }),
    question: text("question").notNull(),
    answer: text("answer").notNull(),
    displayOrder: integer("display_order").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    competitionIdx: index("competition_faq_competition_idx").on(table.competitionId),
    competitionDisplayOrderIdx: index(
      "competition_faq_competition_display_idx",
    ).on(table.competitionId, table.displayOrder, table.createdAt),
  }),
);

export const competitionRegistrationWindows = pgTable("competition_registration_window", {
  id: uuid("id").defaultRandom().primaryKey(),
  competitionId: uuid("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
  episodeId: uuid("episode_id").notNull(),
  windowVersion: integer("window_version").notNull(),
  startAt: timestamp("start_at", { withTimezone: true }),
  endAt: timestamp("end_at", { withTimezone: true }),
  effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
  effectiveTo: timestamp("effective_to", { withTimezone: true }),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
  source: varchar("source", { length: 32 }).$type<"live" | "observed-current">().notNull(),
  operatorUserId: uuid("operator_user_id").references(() => users.id, { onDelete: "set null" }),
  reason: text("reason").notNull(),
  commandId: uuid("command_id").unique(),
}, table => ({
  episodeVersion: uniqueIndex("competition_registration_window_episode_version_idx").on(table.competitionId, table.episodeId, table.windowVersion),
  current: uniqueIndex("competition_registration_window_current_idx").on(table.competitionId).where(sql`${table.effectiveTo} IS NULL`),
  time: index("competition_registration_window_time_idx").on(table.competitionId, table.effectiveFrom, table.id),
}));

export const competitionRegistrationPublications = pgTable("competition_registration_publication", {
  id: uuid("id").defaultRandom().primaryKey(),
  competitionId: uuid("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
  source: varchar("source", { length: 32 }).$type<"status-transition" | "admin-attested">().notNull(),
  confidence: varchar("confidence", { length: 16 }).$type<"confirmed" | "attested">().notNull(),
  operatorUserId: uuid("operator_user_id").references(() => users.id, { onDelete: "set null" }),
  reason: text("reason").notNull(),
  evidence: text("evidence"),
  supersedesId: uuid("supersedes_id").unique().references((): AnyPgColumn => competitionRegistrationPublications.id),
}, table => ({ time: index("competition_registration_publication_time_idx").on(table.competitionId, table.occurredAt, table.id) }));
