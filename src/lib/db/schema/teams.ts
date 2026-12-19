import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { competitions } from "./competitions";
import { users } from "./users";
import { roleAssignments } from "./auth";
import type { TeamApplicationStatus, TeamCommandResult, TeamStatus } from "../../contracts/teams";

export const competitionTeams = pgTable("competition_team", {
  id: uuid("id").defaultRandom().primaryKey(),
  competitionId: uuid("competition_id").notNull().references(() => competitions.id, { onDelete: "restrict" }),
  selectedSubTrack: varchar("selected_sub_track", { length: 200 }),
  scopeKey: text("scope_key").notNull(),
  captainUserId: uuid("captain_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  name: varchar("name", { length: 80 }).notNull(), description: text("description").notNull(),
  recruitmentText: text("recruitment_text").notNull(), capacity: integer("capacity").notNull(),
  registrationDraftCiphertext: text("registration_draft_ciphertext"),
  acceptsMessages: boolean("accepts_messages").default(true).notNull(),
  status: text("status").$type<TeamStatus>().default("recruiting").notNull(),
  version: integer("version").default(1).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, table => ({
  scopeIdentity: unique("competition_team_scope_identity").on(table.id, table.competitionId, table.scopeKey),
  scopeCheck: check("competition_team_scope_check", sql`${table.scopeKey} = ${table.competitionId}::text || ':' || btrim(coalesce(${table.selectedSubTrack}, ''))`),
  capacityCheck: check("competition_team_capacity_check", sql`${table.capacity} between 2 and 100 and ${table.version} > 0`),
  statusCheck: check("competition_team_status_check", sql`${table.status} in ('recruiting','closed','frozen','dissolved')`),
  listIdx: index("competition_team_list_idx").on(table.competitionId, table.status, table.updatedAt, table.id),
  captainIdx: index("competition_team_captain_created_idx").on(table.captainUserId, table.createdAt, table.id),
}));
export const teamJoinApplications = pgTable("team_join_application", {
  id: uuid("id").defaultRandom().primaryKey(), teamId: uuid("team_id").notNull(),
  competitionId: uuid("competition_id").notNull(), scopeKey: text("scope_key").notNull(),
  applicantUserId: uuid("applicant_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  attemptNo: integer("attempt_no").notNull(), status: text("status").$type<TeamApplicationStatus>().default("pending_leader_review").notNull(),
  message: text("message").notNull(), version: integer("version").default(1).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(), updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, table => ({
  teamScopeFk: foreignKey({ name: "team_application_team_scope_fk", columns: [table.teamId, table.competitionId, table.scopeKey], foreignColumns: [competitionTeams.id, competitionTeams.competitionId, competitionTeams.scopeKey] }),
  pendingUnique: uniqueIndex("team_application_pending_unique").on(table.scopeKey, table.applicantUserId).where(sql`${table.status} in ('pending_leader_review','pending_admin_review')`),
  attemptUnique: uniqueIndex("team_application_attempt_unique").on(table.teamId, table.applicantUserId, table.attemptNo),
  statusCheck: check("team_application_status_check", sql`${table.status} in ('pending_leader_review','rejected_by_leader','pending_admin_review','rejected_by_admin','approved','cancelled','expired') and ${table.version} > 0 and ${table.attemptNo} > 0`),
  queueIdx: index("team_application_queue_idx").on(table.competitionId, table.status, table.createdAt, table.id),
  applicantIdx: index("team_application_applicant_created_idx").on(table.applicantUserId, table.createdAt, table.id),
  teamIdx: index("team_application_team_created_idx").on(table.teamId, table.createdAt, table.id),
}));
export const teamMemberships = pgTable("team_membership", {
  id: uuid("id").defaultRandom().primaryKey(), teamId: uuid("team_id").notNull(),
  competitionId: uuid("competition_id").notNull(), scopeKey: text("scope_key").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  role: text("role").$type<"captain" | "member">().notNull(),
  status: text("status").$type<"active" | "left" | "removed">().default("active").notNull(),
  origin: text("origin").$type<"create" | "review">().notNull(),
  originApplicationId: uuid("origin_application_id").references(() => teamJoinApplications.id, { onDelete: "restrict" }),
  joinedAt: timestamp("joined_at", { withTimezone: true }).defaultNow().notNull(),
  leftAt: timestamp("left_at", { withTimezone: true }), version: integer("version").default(1).notNull(),
}, table => ({
  teamScopeFk: foreignKey({ name: "team_membership_team_scope_fk", columns: [table.teamId, table.competitionId, table.scopeKey], foreignColumns: [competitionTeams.id, competitionTeams.competitionId, competitionTeams.scopeKey] }),
  teamIdx: index("team_membership_team_active_idx").on(table.teamId, table.status),
  activeUnique: uniqueIndex("team_membership_active_scope_unique").on(table.scopeKey, table.userId).where(sql`${table.status} = 'active'`),
  captainUnique: uniqueIndex("team_membership_active_captain_unique").on(table.teamId).where(sql`${table.status} = 'active' and ${table.role} = 'captain'`),
  originUnique: uniqueIndex("team_membership_application_unique").on(table.originApplicationId),
  stateCheck: check("team_membership_state_check", sql`${table.status} in ('active','left','removed') and ${table.role} in ('captain','member') and ((${table.origin} = 'create' and ${table.originApplicationId} is null and ${table.role} = 'captain') or (${table.origin} = 'review' and ${table.originApplicationId} is not null and ${table.role} = 'member')) and ${table.version} > 0`),
}));
export const teamActionLogs = pgTable("team_action_log", {
  id: uuid("id").defaultRandom().primaryKey(), actorId: uuid("actor_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  effectiveGrantId: uuid("effective_grant_id").references(() => roleAssignments.id, { onDelete: "restrict" }),
  teamId: uuid("team_id").notNull().references(() => competitionTeams.id, { onDelete: "restrict" }),
  applicationId: uuid("application_id").references(() => teamJoinApplications.id, { onDelete: "restrict" }),
  action: varchar("action", { length: 64 }).notNull(), fromStatus: text("from_status"), toStatus: text("to_status"),
  reason: text("reason"), requestId: varchar("request_id", { length: 128 }).notNull(),
  policyVersion: varchar("policy_version", { length: 32 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, table => ({ teamCreatedIdx: index("team_action_log_team_created_idx").on(table.teamId, table.createdAt) }));
export const teamCommandReceipts = pgTable("team_command_receipt", {
  id: uuid("id").defaultRandom().primaryKey(),
  actorId: uuid("actor_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  operation: varchar("operation", { length: 80 }).notNull(), idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  result: jsonb("result").$type<TeamCommandResult>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, table => ({ keyUnique: uniqueIndex("team_command_receipt_key_unique").on(table.actorId, table.operation, table.idempotencyKey) }));
export const teamNotificationOutbox = pgTable("team_notification_outbox", {
  id: uuid("id").defaultRandom().primaryKey(), eventKey: varchar("event_key", { length: 180 }).notNull(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  teamId: uuid("team_id").notNull().references(() => competitionTeams.id, { onDelete: "restrict" }),
  applicationId: uuid("application_id").references(() => teamJoinApplications.id, { onDelete: "restrict" }),
  eventType: varchar("event_type", { length: 64 }).notNull(), payload: jsonb("payload").$type<{ status: string; version: number }>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }), attempts: integer("attempts").default(0).notNull(),
}, table => ({ eventUnique: uniqueIndex("team_notification_event_unique").on(table.eventKey), pendingIdx: index("team_notification_pending_idx").on(table.createdAt).where(sql`${table.deliveredAt} is null`) }));

export const teamNotifications = pgTable("team_notification", {
  id: uuid("id").defaultRandom().primaryKey(), eventKey: varchar("event_key", { length: 180 }).notNull(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  teamId: uuid("team_id").notNull().references(() => competitionTeams.id, { onDelete: "restrict" }),
  applicationId: uuid("application_id").references(() => teamJoinApplications.id, { onDelete: "restrict" }),
  eventType: varchar("event_type", { length: 64 }).notNull(), payload: jsonb("payload").$type<{status: string; version: number}>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(), readAt: timestamp("read_at", { withTimezone: true }),
}, table => ({eventUnique: uniqueIndex("team_notification_inbox_event_unique").on(table.eventKey), userCreatedIdx: index("team_notification_user_created_idx").on(table.userId, table.createdAt)}));
