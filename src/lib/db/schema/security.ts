import { bigserial, boolean, date, index, inet, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
// Retained storage schema only; enrichment and all runtime reads/writes were retired.
interface IpGeoResult {
  country: string | null;
  province: string | null;
  city: string | null;
  district: string | null;
  isp: string | null;
  lng: number | null;
  lat: number | null;
  source: string;
  datasetVersion: string;
  datasetBuiltAt?: string | null;
  resolvedAt: string;
  coordinateSystem: "WGS84" | "GCJ02" | "unknown";
}
import { users } from "./users";
import { sql } from "drizzle-orm";

export const ipGeoMapping = pgTable("ip_geo_mapping", {
  ip: inet("ip").primaryKey(),
  localResult: jsonb("local_result").$type<IpGeoResult>().notNull(),
  remoteResult: jsonb("remote_result").$type<IpGeoResult>(),
  displayResult: jsonb("display_result").$type<IpGeoResult>().notNull(),
  coverage: varchar("coverage", { length: 16 }).notNull(),
  conflict: boolean("conflict").default(false).notNull(),
  eligible: boolean("eligible").notNull(),
  status: varchar("status", { length: 32 }).notNull(),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  nextRetryAt: timestamp("next_retry_at", { withTimezone: true }).notNull(),
  localExpiresAt: timestamp("local_expires_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  attempts: integer("attempts").default(0).notNull(),
  lastError: varchar("last_error", { length: 32 }),
  leaseToken: uuid("lease_token"),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, table => ({
  dueIdx: index("ip_geo_mapping_due_idx").on(table.nextRetryAt).where(sql`${table.eligible} = true`),
  retentionIdx: index("ip_geo_mapping_last_seen_idx").on(table.lastSeenAt),
}));

export const ipGeoDailyBudget = pgTable("ip_geo_daily_budget", {
  day: date("day").primaryKey(),
  calls: integer("calls").default(0).notNull(),
  nextCallAt: timestamp("next_call_at", { withTimezone: true }),
  stopUntil: timestamp("stop_until", { withTimezone: true }),
  lastError: varchar("last_error", { length: 32 }),
});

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

export const securityRuleTargets = pgTable("security_rule_target", {
  key: text("key").primaryKey(),
  targetType: varchar("target_type", { length: 8 }).notNull(),
  targetValue: varchar("target_value", { length: 255 }).notNull(),
  nextEvaluateAt: timestamp("next_evaluate_at", { withTimezone: true }).notNull(),
}, table => ({ dueIdx: index("security_rule_target_due_idx").on(table.nextEvaluateAt) }));

export const securityEvents = pgTable(
  "security_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    source: varchar("source", { length: 64 }).notNull(),
    ruleProcessedAt: timestamp("rule_processed_at", { withTimezone: true }),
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
    rulePendingIdx: index("security_events_rule_pending_idx").on(table.createdAt, table.id).where(sql`${table.ruleProcessedAt} is null`),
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
    ruleProcessedAt: timestamp("rule_processed_at", { withTimezone: true }),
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
    rulePendingIdx: index("security_actions_rule_pending_idx").on(table.updatedAt, table.id).where(sql`${table.ruleProcessedAt} is null`),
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

export const accessPolicyCacheLeases = pgTable("access_policy_cache_lease", {
  instanceId: uuid("instance_id").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, table => ({ expiryIdx: index("access_policy_cache_lease_expiry_idx").on(table.expiresAt) }));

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
