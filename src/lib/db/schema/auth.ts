import { index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { users } from "./users";
import { roleScopeEnum, userRoleEnum } from "./enums";
import { competitions } from "./competitions";
import { sql } from "drizzle-orm";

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
    clubSlug: varchar("club_slug", { length: 128 }),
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
    userRoleClubUnique: uniqueIndex("role_assignment_user_role_club_unique")
      .on(table.userId, table.role, table.clubSlug)
      .where(sql`${table.scopeType} = 'club' and ${table.revokedAt} is null`),
    userIdx: index("role_assignment_user_idx").on(table.userId),
    competitionIdx: index("role_assignment_competition_idx").on(
      table.competitionId,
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

export const authSchema = {
  usersTable: users,
  accountsTable: authAccounts,
  sessionsTable: authSessions,
  verificationTokensTable: authVerificationTokens,
};
