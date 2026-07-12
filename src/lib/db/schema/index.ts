import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const userStatusEnum = pgEnum("user_status", [
  "active",
  "pending_verification",
  "disabled",
]);

export const userRoleEnum = pgEnum("user_role", [
  "super_admin",
  "business_admin",
  "competition_admin",
  "analytics_viewer",
  "security_admin",
  "temporary_admin",
  "content_editor",
  "supervisor",
  "student_user",
]);

export const roleScopeEnum = pgEnum("role_scope", ["global", "competition"]);

export const competitionStatusEnum = pgEnum("competition_status", [
  "draft",
  "upcoming",
  "registration_open",
  "in_progress",
  "finished",
  "previous_recording",
  "archived",
]);

export const competitionCtaTypeEnum = pgEnum("competition_cta_type", [
  "official_only",
  "official_plus_profile",
  "internal_only",
]);

export const competitionRecognitionEnum = pgEnum("competition_recognition", [
  "school_listed",
  "national_listed",
  "school_and_national",
  "unlisted",
]);

export const registrationModeEnum = pgEnum("registration_mode", [
  "individual",
  "team",
  "both",
]);

export const registrationApplyModeEnum = pgEnum("registration_apply_mode", [
  "individual",
  "team",
]);

export const registrationFormStatusEnum = pgEnum("registration_form_status", [
  "draft",
  "published",
  "archived",
]);

export const registrationFormVersionStatusEnum = pgEnum(
  "registration_form_version_status",
  ["draft", "active", "retired"],
);

export const registrationFieldScopeEnum = pgEnum("registration_field_scope", [
  "registration",
  "team_member",
]);

export const registrationStatusEnum = pgEnum("registration_status", [
  "draft",
  "submitted",
  "approved",
  "rejected",
  "withdrawn",
  "cancelled",
]);

export const registrationRevisionActionEnum = pgEnum(
  "registration_revision_action",
  ["save_draft", "submit", "resubmit", "withdraw"],
);

export const registrationAuditActionEnum = pgEnum("registration_audit_action", [
  "submit",
  "resubmit",
  "approve",
  "reject",
  "withdraw",
  "cancel",
  "system_cancel",
]);

export const noticePriorityEnum = pgEnum("notice_priority", [
  "normal",
  "important",
  "critical",
]);

export const noticeDeliveryScopeEnum = pgEnum("notice_delivery_scope", [
  "competition",
  "global",
]);

export const noticeStatusEnum = pgEnum("notice_status", [
  "draft",
  "published",
  "withdrawn",
]);

export const attachmentVisibilityEnum = pgEnum("attachment_visibility", [
  "public",
  "admin_only",
]);

export const questionStatusEnum = pgEnum("question_status", [
  "open",
  "closed",
  "hidden",
]);

export const users = pgTable(
  "user",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: varchar("name", { length: 100 }).notNull(),
    email: varchar("email", { length: 255 }).notNull(),
    emailHash: varchar("email_hash", { length: 64 }),
    emailCiphertext: text("email_ciphertext"),
    emailVerified: timestamp("email_verified", { withTimezone: true }),
    image: text("image"),
    passwordHash: text("password_hash"),
    studentNo: varchar("student_no", { length: 64 }),
    studentNoHash: varchar("student_no_hash", { length: 64 }),
    studentNoCiphertext: text("student_no_ciphertext"),
    college: varchar("college", { length: 120 }),
    className: varchar("class_name", { length: 120 }),
    major: varchar("major", { length: 120 }),
    grade: varchar("grade", { length: 64 }),
    phone: varchar("phone", { length: 64 }),
    phoneHash: varchar("phone_hash", { length: 64 }),
    phoneCiphertext: text("phone_ciphertext"),
    status: userStatusEnum("status").default("active").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    emailUnique: uniqueIndex("user_email_unique").on(table.email),
    emailHashUnique: uniqueIndex("user_email_hash_unique").on(table.emailHash),
  }),
);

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
    registrationMode: registrationModeEnum("registration_mode")
      .default("individual")
      .notNull(),
    maxTeamSize: integer("max_team_size").default(1).notNull(),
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
  }),
);

export const roleAssignments = pgTable(
  "role_assignment",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: userRoleEnum("role").notNull(),
    scopeType: roleScopeEnum("scope_type").notNull(),
    competitionId: uuid("competition_id").references(() => competitions.id, {
      onDelete: "cascade",
    }),
    grantedBy: uuid("granted_by").references(() => users.id, {
      onDelete: "set null",
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => ({
    userRoleScopeUnique: uniqueIndex("role_assignment_user_role_scope_unique")
      .on(table.userId, table.role, table.scopeType, table.competitionId)
      .where(sql`${table.revokedAt} is null`),
    userIdx: index("role_assignment_user_idx").on(table.userId),
    competitionIdx: index("role_assignment_competition_idx").on(
      table.competitionId,
    ),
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

export const registrationForms = pgTable(
  "registration_form",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id, { onDelete: "cascade" }),
    status: registrationFormStatusEnum("status").default("draft").notNull(),
    applyMode: registrationModeEnum("apply_mode").default("individual").notNull(),
    maxTeamSize: integer("max_team_size").default(1).notNull(),
    maxAdvisors: integer("max_advisors").default(2).notNull(),
    advisorsRequired: boolean("advisors_required").default(false).notNull(),
    currentVersionId: uuid("current_version_id"),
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
    competitionUnique: uniqueIndex("registration_form_competition_unique").on(
      table.competitionId,
    ),
  }),
);

export const registrationFormVersions = pgTable(
  "registration_form_version",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    formId: uuid("form_id")
      .notNull()
      .references(() => registrationForms.id, { onDelete: "cascade" }),
    versionNo: integer("version_no").notNull(),
    status: registrationFormVersionStatusEnum("status").default("draft").notNull(),
    changeNote: text("change_note"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    versionUnique: unique("registration_form_version_form_version_unique").on(
      table.formId,
      table.versionNo,
    ),
    formIdx: index("registration_form_version_form_idx").on(table.formId),
  }),
);

export const registrationFormFields = pgTable(
  "registration_form_field",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    formVersionId: uuid("form_version_id")
      .notNull()
      .references(() => registrationFormVersions.id, { onDelete: "cascade" }),
    fieldKey: varchar("field_key", { length: 120 }).notNull(),
    label: varchar("label", { length: 160 }).notNull(),
    fieldType: varchar("field_type", { length: 80 }).notNull(),
    scope: registrationFieldScopeEnum("scope").default("registration").notNull(),
    isRequired: boolean("is_required").default(false).notNull(),
    displayOrder: integer("display_order").default(0).notNull(),
    exportOrder: integer("export_order").default(0).notNull(),
    exportLabel: varchar("export_label", { length: 160 }),
    placeholder: text("placeholder"),
    helpText: text("help_text"),
    defaultValueJson: jsonb("default_value_json")
      .$type<Record<string, unknown> | string | number | boolean | null>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    optionsJson: jsonb("options_json")
      .$type<Array<Record<string, unknown>>>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    validationJson: jsonb("validation_json")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    visibilityRuleJson: jsonb("visibility_rule_json")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    fieldKeyUnique: unique("registration_form_field_version_field_key_unique").on(
      table.formVersionId,
      table.fieldKey,
    ),
    formVersionIdx: index("registration_form_field_form_version_idx").on(
      table.formVersionId,
    ),
  }),
);

export const registrations = pgTable(
  "registration",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    registrationNo: varchar("registration_no", { length: 32 }).notNull(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competitions.id, { onDelete: "cascade" }),
    formVersionId: uuid("form_version_id")
      .notNull()
      .references(() => registrationFormVersions.id, { onDelete: "restrict" }),
    applicantUserId: uuid("applicant_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    applyMode: registrationApplyModeEnum("apply_mode").notNull(),
    status: registrationStatusEnum("status").default("draft").notNull(),
    revisionNo: integer("revision_no").default(0).notNull(),
    payloadJson: jsonb("payload_json")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    applicantSnapshotJson: jsonb("applicant_snapshot_json")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    lastReviewedAt: timestamp("last_reviewed_at", { withTimezone: true }),
    lastReviewedBy: uuid("last_reviewed_by").references(() => users.id, {
      onDelete: "set null",
    }),
    latestReviewComment: text("latest_review_comment"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    registrationNoUnique: uniqueIndex("registration_no_unique").on(
      table.registrationNo,
    ),
    statusIdx: index("registration_status_idx").on(table.status),
    applicantIdx: index("registration_applicant_idx").on(table.applicantUserId),
    applicantUpdatedIdx: index("registration_applicant_updated_idx").on(
      table.applicantUserId,
      table.updatedAt,
    ),
    competitionStatusIdx: index("registration_competition_status_idx").on(
      table.competitionId,
      table.status,
    ),
    activeRegistrationUnique: uniqueIndex(
      "registration_competition_applicant_sub_track_active_unique",
    )
      .on(
        table.competitionId,
        table.applicantUserId,
        sql`coalesce(${table.payloadJson} ->> 'selectedSubTrack', '')`,
      )
      .where(
        sql`${table.status} in ('draft', 'submitted', 'approved', 'rejected')`,
      ),
  }),
);

export const registrationTeamMembers = pgTable(
  "registration_team_member",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    registrationId: uuid("registration_id")
      .notNull()
      .references(() => registrations.id, { onDelete: "cascade" }),
    sortOrder: integer("sort_order").default(0).notNull(),
    isLeader: boolean("is_leader").default(false).notNull(),
    memberRole: varchar("member_role", { length: 120 }),
    name: varchar("name", { length: 100 }).notNull(),
    studentNo: varchar("student_no", { length: 64 }),
    studentNoHash: varchar("student_no_hash", { length: 64 }),
    studentNoCiphertext: text("student_no_ciphertext"),
    college: varchar("college", { length: 120 }),
    major: varchar("major", { length: 120 }),
    grade: varchar("grade", { length: 64 }),
    phone: varchar("phone", { length: 64 }),
    phoneHash: varchar("phone_hash", { length: 64 }),
    phoneCiphertext: text("phone_ciphertext"),
    email: varchar("email", { length: 255 }),
    emailHash: varchar("email_hash", { length: 64 }),
    emailCiphertext: text("email_ciphertext"),
    memberPayloadJson: jsonb("member_payload_json")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    registrationIdx: index("registration_team_member_registration_idx").on(
      table.registrationId,
    ),
  }),
);

export const registrationRevisions = pgTable(
  "registration_revision",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    registrationId: uuid("registration_id")
      .notNull()
      .references(() => registrations.id, { onDelete: "cascade" }),
    revisionNo: integer("revision_no").notNull(),
    actionType: registrationRevisionActionEnum("action_type").notNull(),
    payloadSnapshotJson: jsonb("payload_snapshot_json")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    teamSnapshotJson: jsonb("team_snapshot_json")
      .$type<Array<Record<string, unknown>>>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    applicantSnapshotJson: jsonb("applicant_snapshot_json")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    formVersionId: uuid("form_version_id")
      .notNull()
      .references(() => registrationFormVersions.id, { onDelete: "restrict" }),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    registrationRevisionUnique: unique(
      "registration_revision_registration_revision_no_unique",
    ).on(table.registrationId, table.revisionNo),
    registrationIdx: index("registration_revision_registration_idx").on(
      table.registrationId,
    ),
  }),
);

export const registrationAuditLogs = pgTable(
  "registration_audit_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    registrationId: uuid("registration_id")
      .notNull()
      .references(() => registrations.id, { onDelete: "cascade" }),
    fromStatus: registrationStatusEnum("from_status").notNull(),
    toStatus: registrationStatusEnum("to_status").notNull(),
    action: registrationAuditActionEnum("action").notNull(),
    operatorUserId: uuid("operator_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    operatorRole: userRoleEnum("operator_role").notNull(),
    comment: text("comment").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    registrationCreatedAtIdx: index("registration_audit_log_registration_created_idx").on(
      table.registrationId,
      table.createdAt,
    ),
  }),
);

export const eventLogs = pgTable(
  "event_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    sessionId: varchar("session_id", { length: 128 }),
    eventType: varchar("event_type", { length: 120 }).notNull(),
    targetType: varchar("target_type", { length: 120 }),
    targetId: varchar("target_id", { length: 120 }),
    sourcePage: varchar("source_page", { length: 255 }),
    referrer: varchar("referrer", { length: 255 }),
    metadataJson: jsonb("metadata_json")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    eventTypeCreatedIdx: index("event_log_event_type_created_idx").on(
      table.eventType,
      table.createdAt,
    ),
    targetIdx: index("event_log_target_idx").on(table.targetType, table.targetId),
    userCreatedIdx: index("event_log_user_created_idx").on(
      table.userId,
      table.createdAt,
    ),
  }),
);

export const apiErrorLogs = pgTable(
  "api_error_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    requestId: varchar("request_id", { length: 80 }),
    scope: varchar("scope", { length: 160 }).notNull(),
    method: varchar("method", { length: 12 }),
    path: varchar("path", { length: 255 }),
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    statusCode: integer("status_code"),
    errorName: varchar("error_name", { length: 120 }).notNull(),
    errorMessage: text("error_message").notNull(),
    detailJson: jsonb("detail_json")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    scopeCreatedIdx: index("api_error_log_scope_created_idx").on(
      table.scope,
      table.createdAt,
    ),
    statusCreatedIdx: index("api_error_log_status_created_idx").on(
      table.statusCode,
      table.createdAt,
    ),
  }),
);

export const securityEvents = pgTable(
  "security_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    source: varchar("source", { length: 64 }).notNull(),
    eventType: varchar("event_type", { length: 120 }).notNull(),
    severity: varchar("severity", { length: 16 }).default("info").notNull(),
    ip: varchar("ip", { length: 128 }),
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    method: varchar("method", { length: 12 }),
    path: varchar("path", { length: 255 }),
    status: integer("status"),
    userAgent: text("user_agent"),
    requestId: varchar("request_id", { length: 80 }),
    origin: varchar("origin", { length: 255 }),
    referer: varchar("referer", { length: 255 }),
    ruleId: varchar("rule_id", { length: 120 }),
    ruleMessage: text("rule_message"),
    metadataJson: jsonb("metadata_json")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    rawJson: jsonb("raw_json")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    alertId: uuid("alert_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    eventTypeCreatedIdx: index("security_events_event_type_created_idx").on(
      table.eventType,
      table.createdAt,
    ),
    severityCreatedIdx: index("security_events_severity_created_idx").on(
      table.severity,
      table.createdAt,
    ),
    sourceCreatedIdx: index("security_events_source_created_idx").on(
      table.source,
      table.createdAt,
    ),
    ipCreatedIdx: index("security_events_ip_created_idx").on(
      table.ip,
      table.createdAt,
    ),
    userCreatedIdx: index("security_events_user_created_idx").on(
      table.userId,
      table.createdAt,
    ),
  }),
);

export const securityAlerts = pgTable(
  "security_alerts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    alertType: varchar("alert_type", { length: 120 }).notNull(),
    severity: varchar("severity", { length: 16 }).notNull(),
    status: varchar("status", { length: 16 }).default("new").notNull(),
    ruleId: varchar("rule_id", { length: 120 }).notNull(),
    targetType: varchar("target_type", { length: 64 }).notNull(),
    targetValue: varchar("target_value", { length: 255 }).notNull(),
    summary: text("summary").notNull(),
    suggestedAction: varchar("suggested_action", { length: 120 }),
    eventCount: integer("event_count").default(0).notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
    evidenceJson: jsonb("evidence_json")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    fingerprint: varchar("fingerprint", { length: 255 }).notNull(),
    acknowledgedBy: uuid("acknowledged_by").references(() => users.id, {
      onDelete: "set null",
    }),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    resolvedBy: uuid("resolved_by").references(() => users.id, {
      onDelete: "set null",
    }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    fingerprintUnique: uniqueIndex("security_alerts_fingerprint_unique").on(
      table.fingerprint,
    ),
    statusSeverityIdx: index("security_alerts_status_severity_idx").on(
      table.status,
      table.severity,
    ),
    targetIdx: index("security_alerts_target_idx").on(
      table.targetType,
      table.targetValue,
    ),
    ruleIdIdx: index("security_alerts_rule_id_idx").on(table.ruleId),
    createdAtIdx: index("security_alerts_created_at_idx").on(table.createdAt),
  }),
);

export const securityActions = pgTable(
  "security_actions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    actionType: varchar("action_type", { length: 120 }).notNull(),
    targetType: varchar("target_type", { length: 64 }).notNull(),
    targetValue: varchar("target_value", { length: 255 }).notNull(),
    sourceAlertId: uuid("source_alert_id").references(() => securityAlerts.id, {
      onDelete: "set null",
    }),
    reason: text("reason").notNull(),
    status: varchar("status", { length: 16 }).default("pending").notNull(),
    ttlSeconds: integer("ttl_seconds"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    approvedBy: uuid("approved_by").references(() => users.id, {
      onDelete: "set null",
    }),
    executedAt: timestamp("executed_at", { withTimezone: true }),
    metadataJson: jsonb("metadata_json")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    statusCreatedIdx: index("security_actions_status_created_idx").on(
      table.status,
      table.createdAt,
    ),
    targetIdx: index("security_actions_target_idx").on(
      table.targetType,
      table.targetValue,
    ),
    sourceAlertIdx: index("security_actions_source_alert_idx").on(
      table.sourceAlertId,
    ),
  }),
);

export const securityActionReceipts = pgTable(
  "security_action_receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    actionId: uuid("action_id")
      .notNull()
      .references(() => securityActions.id, { onDelete: "cascade" }),
    executor: varchar("executor", { length: 64 }).notNull(),
    status: varchar("status", { length: 16 }).notNull(),
    detail: text("detail"),
    rawJson: jsonb("raw_json")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    actionObservedIdx: index("security_action_receipts_action_observed_idx").on(
      table.actionId,
      table.observedAt,
    ),
  }),
);

export const accessLog = pgTable(
  "access_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ip: varchar("ip", { length: 64 }).notNull(),
    ipHash: varchar("ip_hash", { length: 128 }),
    country: varchar("country", { length: 64 }),
    province: varchar("province", { length: 64 }),
    city: varchar("city", { length: 64 }),
    isp: varchar("isp", { length: 128 }),
    path: text("path"),
    method: varchar("method", { length: 16 }),
    userAgent: text("user_agent"),
    referer: text("referer"),
    isGuangdong: boolean("is_guangdong").default(false).notNull(),
    isWhitelisted: boolean("is_whitelisted").default(false).notNull(),
    isBlocked: boolean("is_blocked").default(false).notNull(),
    riskLevel: varchar("risk_level", { length: 32 }).default("low").notNull(),
    reason: text("reason"),
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    metadataJson: jsonb("metadata_json")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    createdAtIdx: index("access_log_created_at_idx").on(table.createdAt),
    ipCreatedIdx: index("access_log_ip_created_at_idx").on(table.ip, table.createdAt),
    riskCreatedIdx: index("access_log_risk_created_at_idx").on(table.riskLevel, table.createdAt),
    blockedCreatedIdx: index("access_log_blocked_created_at_idx").on(
      table.isBlocked,
      table.createdAt,
    ),
  }),
);

export const ipWhitelist = pgTable(
  "ip_whitelist",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ipCidr: varchar("ip_cidr", { length: 128 }).notNull(),
    remark: text("remark"),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    enabled: boolean("enabled").default(true).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    cidrUnique: uniqueIndex("ip_whitelist_ip_cidr_unique").on(table.ipCidr),
    enabledExpiresIdx: index("ip_whitelist_enabled_expires_at_idx").on(
      table.enabled,
      table.expiresAt,
    ),
  }),
);

export const accessPolicy = pgTable(
  "access_policy",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    name: varchar("name", { length: 128 }).notNull(),
    policyType: varchar("policy_type", { length: 64 }).notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    config: jsonb("config")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    policyTypeUnique: uniqueIndex("access_policy_policy_type_unique").on(table.policyType),
    enabledUpdatedIdx: index("access_policy_enabled_updated_at_idx").on(
      table.enabled,
      table.updatedAt,
    ),
  }),
);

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

export const genderEnum = pgEnum("gender", ["male", "female", "other"]);

export const inSchoolStatusEnum = pgEnum("in_school_status", [
  "yes",
  "no",
  "graduated",
]);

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

export const experiencePostStatusEnum = pgEnum("experience_post_status", [
  "draft",
  "pending_review",
  "published",
  "offline",
]);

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

export const hallOfFameStatusEnum = pgEnum("hall_of_fame_status", [
  "invited",
  "candidate",
  "active",
  "hidden",
]);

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

// ---- 社团模块 ----

export const clubContentTypeEnum = pgEnum("club_content_type", [
  "recruitment",
  "activity",
  "announcement",
  "event_summary",
]);

export const clubContentStatusEnum = pgEnum("club_content_status", [
  "draft",
  "pending_review",
  "published",
  "rejected",
  "archived",
  "offline",
]);

export const clubContactTypeEnum = pgEnum("club_contact_type", [
  "advisor",
  "student_lead",
  "email",
  "wechat",
  "qq_group",
]);

export const clubs = pgTable(
  "club",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    slug: varchar("slug", { length: 128 }).notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    shortName: varchar("short_name", { length: 100 }),
    slogan: varchar("slogan", { length: 300 }),
    description: text("description"),
    descriptionStorageKey: varchar("description_storage_key", {
      length: 512,
    }),
    coverImage: text("cover_image"),
    themeColor: varchar("theme_color", { length: 120 }),
    logoUrl: text("logo_url"),
    focusAreas: jsonb("focus_areas")
      .$type<string[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    joinGuide: text("join_guide"),
    isActive: boolean("is_active").default(true).notNull(),
    displayOrder: integer("display_order").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    slugUnique: uniqueIndex("club_slug_unique").on(table.slug),
    activeOrderIdx: index("club_active_order_idx").on(
      table.isActive,
      table.displayOrder,
    ),
  }),
);

export const clubAdmins = pgTable(
  "club_admin",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clubId: uuid("club_id")
      .notNull()
      .references(() => clubs.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    grantedBy: uuid("granted_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => ({
    uniqueActive: uniqueIndex("club_admin_unique_active_idx")
      .on(table.clubId, table.userId)
      .where(sql`${table.revokedAt} is null`),
    userIdx: index("club_admin_user_idx").on(table.userId),
    clubIdx: index("club_admin_club_idx").on(table.clubId),
    userRevokedIdx: index("club_admin_user_revoked_idx").on(
      table.userId,
      table.revokedAt,
    ),
  }),
);

export const clubContents = pgTable(
  "club_content",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clubId: uuid("club_id")
      .notNull()
      .references(() => clubs.id, { onDelete: "cascade" }),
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
    recruitmentStartAt: timestamp("recruitment_start_at", {
      withTimezone: true,
    }),
    recruitmentEndAt: timestamp("recruitment_end_at", { withTimezone: true }),
    registrationUrl: text("registration_url"),
    eventStartAt: timestamp("event_start_at", { withTimezone: true }),
    eventEndAt: timestamp("event_end_at", { withTimezone: true }),
    eventLocation: varchar("event_location", { length: 255 }),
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
      table.clubId,
      table.contentType,
    ),
    statusIdx: index("club_content_status_idx").on(table.status),
    clubStatusIdx: index("club_content_club_status_idx").on(
      table.clubId,
      table.status,
    ),
    authorIdx: index("club_content_author_idx").on(table.authorId),
    publishedIdx: index("club_content_published_idx").on(
      table.status,
      table.publishedAt,
    ),
    clubStatusPubIdx: index("club_content_club_status_pub_idx").on(
      table.clubId,
      table.status,
      table.publishedAt,
    ),
    typeStatusIdx: index("club_content_type_status_idx").on(
      table.contentType,
      table.status,
    ),
  }),
);

export const clubContacts = pgTable(
  "club_contact",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clubId: uuid("club_id")
      .notNull()
      .references(() => clubs.id, { onDelete: "cascade" }),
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
    clubIdx: index("club_contact_club_idx").on(table.clubId),
  }),
);

export const clubMembers = pgTable(
  "club_member",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clubId: uuid("club_id")
      .notNull()
      .references(() => clubs.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: varchar("role", { length: 64 }).default("member"),
    joinedAt: timestamp("joined_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    leftAt: timestamp("left_at", { withTimezone: true }),
  },
  (table) => ({
    uniqueActive: uniqueIndex("club_member_unique_active_idx")
      .on(table.clubId, table.userId)
      .where(sql`${table.leftAt} is null`),
    userIdx: index("club_member_user_idx").on(table.userId, table.leftAt),
    clubIdx: index("club_member_club_idx").on(table.clubId),
  }),
);

export const clubContentLogs = pgTable(
  "club_content_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    contentId: uuid("content_id").references(() => clubContents.id, {
      onDelete: "set null",
    }),
    operatorId: uuid("operator_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    action: varchar("action", { length: 64 }).notNull(),
    oldStatus: varchar("old_status", { length: 64 }),
    newStatus: varchar("new_status", { length: 64 }),
    description: text("description"),
    ipAddress: varchar("ip_address", { length: 45 }),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    contentIdx: index("club_content_logs_content_idx").on(table.contentId),
    operatorIdx: index("club_content_logs_operator_idx").on(
      table.operatorId,
    ),
  }),
);

export const authAccounts = pgTable(
  "auth_account",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: varchar("type", { length: 32 }).notNull(),
    provider: varchar("provider", { length: 64 }).notNull(),
    providerAccountId: varchar("provider_account_id", { length: 191 }).notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: varchar("token_type", { length: 32 }),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (table) => ({
    pk: primaryKey({
      columns: [table.provider, table.providerAccountId],
      name: "auth_account_provider_provider_account_pk",
    }),
  }),
);

export const authSessions = pgTable(
  "auth_session",
  {
    sessionToken: varchar("session_token", { length: 191 }).notNull().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expires: timestamp("expires", { withTimezone: true }).notNull(),
  },
  (table) => ({
    userIdx: index("auth_session_user_idx").on(table.userId),
  }),
);

export const authVerificationTokens = pgTable(
  "auth_verification_token",
  {
    identifier: varchar("identifier", { length: 191 }).notNull(),
    token: varchar("token", { length: 191 }).notNull(),
    expires: timestamp("expires", { withTimezone: true }).notNull(),
  },
  (table) => ({
    pk: primaryKey({
      columns: [table.identifier, table.token],
      name: "auth_verification_token_identifier_token_pk",
    }),
  }),
);

export const awardStatusEnum = pgEnum("award_status", [
  "pending",
  "approved",
  "rejected",
]);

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
    teamName: varchar("team_name", { length: 200 }),
    teamMembersJson: jsonb("team_members_json")
      .$type<Array<Record<string, unknown>>>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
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

export const authSchema = {
  usersTable: users,
  accountsTable: authAccounts,
  sessionsTable: authSessions,
  verificationTokensTable: authVerificationTokens,
};
