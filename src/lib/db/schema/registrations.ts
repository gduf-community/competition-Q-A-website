import { bigint, boolean, check, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { competitions } from "./competitions";
import { registrationApplyModeEnum, registrationAuditActionEnum, registrationFieldScopeEnum, registrationFormStatusEnum, registrationFormVersionStatusEnum, registrationModeEnum, registrationRevisionActionEnum, registrationStatusEnum, userRoleEnum } from "./enums";
import { users } from "./users";
import { competitionTeams, teamMemberships } from "./teams";
import { sql } from "drizzle-orm";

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
    teamId: uuid("team_id").references(() => competitionTeams.id, { onDelete: "restrict" }),
    teamVersion: integer("team_version"),
    membershipSource: varchar("membership_source", { length: 32 }).$type<"legacy_manual" | "verified_team">().default("legacy_manual").notNull(),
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
    verifiedSourceCheck: check("registration_verified_source_check", sql`(${table.membershipSource} = 'legacy_manual' AND ${table.teamId} IS NULL AND ${table.teamVersion} IS NULL) OR (${table.membershipSource} = 'verified_team' AND ${table.applyMode} = 'team' AND ${table.teamId} IS NOT NULL AND ${table.teamVersion} IS NOT NULL AND ${table.teamVersion} > 0)`),
    activeTeamUnique: uniqueIndex("registration_team_active_unique").on(table.teamId)
      .where(sql`${table.teamId} IS NOT NULL AND ${table.status} in ('draft','submitted','approved','rejected')`),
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
    memberUserId: uuid("member_user_id").references(() => users.id, { onDelete: "restrict" }),
    membershipId: uuid("membership_id").references(() => teamMemberships.id, { onDelete: "restrict" }),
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
    submissionTime: index("registration_revision_submit_time_idx").on(table.createdAt, table.registrationId, table.revisionNo)
      .where(sql`${table.actionType} IN ('submit','resubmit')`),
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
    eventOrder: bigint("event_order", { mode: "bigint" }).default(sql`nextval('registration_audit_event_order_seq')`),
    revisionNo: integer("revision_no"),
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

// One source slot in a submitted revision; identity keys never leave trusted repositories.
export const registrationParticipants = pgTable("registration_participant", {
  id: uuid("id").defaultRandom().primaryKey(),
  registrationId: uuid("registration_id").references(() => registrations.id, { onDelete: "set null" }),
  revisionId: uuid("revision_id").references(() => registrationRevisions.id, { onDelete: "set null" }),
  revisionNo: integer("revision_no").notNull(),
  sourceSlot: varchar("source_slot", { length: 40 }).notNull(),
  participantKey: varchar("participant_key", { length: 80 }),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  verifiedStudentKey: uuid("verified_student_key"),
  memberRole: varchar("member_role", { length: 16 }).notNull(),
  identityTrust: varchar("identity_trust", { length: 16 }).notNull(),
  identitySource: varchar("identity_source", { length: 80 }).notNull(),
  identityVersion: integer("identity_version").default(1).notNull(),
  academicSnapshotJson: jsonb("academic_snapshot_json").$type<{ college: string | null; major: string | null; grade: string | null }>().notNull(),
  snapshotSource: varchar("snapshot_source", { length: 40 }).default("registration-revision").notNull(),
  snapshotVersion: integer("snapshot_version").default(1).notNull(),
  observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
  submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).defaultNow().notNull(),
}, table => ({
  slotUnique: unique("registration_participant_slot_unique").on(table.registrationId, table.revisionNo, table.sourceSlot),
  registrationIdx: index("registration_participant_registration_idx").on(table.registrationId, table.revisionNo),
  keyTimeIdx: index("registration_participant_key_time_idx").on(table.participantKey, table.submittedAt).where(sql`${table.participantKey} is not null`),
  userIdx: index("registration_participant_user_idx").on(table.userId).where(sql`${table.userId} is not null`),
}));

export const registrationParticipantIdentityChanges = pgTable("registration_participant_identity_change", {
  id: uuid("id").primaryKey(),
  participantId: uuid("participant_id").notNull().references(() => registrationParticipants.id, { onDelete: "restrict" }),
  actorUserId: uuid("actor_user_id").notNull(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  previousIdentityJson: jsonb("previous_identity_json").$type<Record<string, unknown>>().notNull(),
  nextIdentityJson: jsonb("next_identity_json").$type<Record<string, unknown>>().notNull(),
  identityVersion: integer("identity_version").notNull(),
  evidenceReference: varchar("evidence_reference", { length: 300 }).notNull(),
  reason: varchar("reason", { length: 500 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, table => ({ participantIdx: index("registration_participant_identity_change_idx").on(table.participantId, table.createdAt) }));

export const registrationCommandReceipts = pgTable("registration_command_receipt", {
  id: uuid("id").defaultRandom().primaryKey(),
  actorId: uuid("actor_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  operation: varchar("operation", { length: 160 }).notNull(),
  commandKey: varchar("command_key", { length: 120 }).notNull(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  registrationNo: varchar("registration_no", { length: 32 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, table => ({ commandUnique: uniqueIndex("registration_command_receipt_key_unique")
  .on(table.actorId, table.operation, table.commandKey) }));
