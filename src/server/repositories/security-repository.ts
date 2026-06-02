import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, lt, lte, sql, type SQL } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import {
  securityActionReceipts,
  securityActions,
  securityAlerts,
  securityEvents,
} from "@/lib/db/schema";

export type SecuritySeverity = "info" | "low" | "medium" | "high" | "critical";
export type SecuritySource =
  | "app"
  | "middleware"
  | "auth"
  | "upload"
  | "admin"
  | "waf"
  | "client"
  | "cloudflare";
export type SecurityAlertStatus = "new" | "ack" | "resolved" | "ignored";
export type SecurityActionStatus =
  | "pending"
  | "executing"
  | "success"
  | "failed"
  | "expired"
  | "rolled_back";

const SECURITY_EVENT_RETENTION_MS = 24 * 60 * 60 * 1000;
const SECURITY_EVENT_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

export interface SecurityEventInput {
  source: SecuritySource | string;
  eventType: string;
  severity?: SecuritySeverity | string;
  ip?: string | null;
  userId?: string | null;
  method?: string | null;
  path?: string | null;
  status?: number | null;
  userAgent?: string | null;
  requestId?: string | null;
  origin?: string | null;
  referer?: string | null;
  ruleId?: string | null;
  ruleMessage?: string | null;
  metadata?: Record<string, unknown>;
  raw?: Record<string, unknown>;
  alertId?: string | null;
  createdAt?: Date;
}

export interface SecurityEventRecord {
  id: string;
  source: string;
  eventType: string;
  severity: string;
  ip: string | null;
  userId: string | null;
  method: string | null;
  path: string | null;
  status: number | null;
  userAgent: string | null;
  requestId: string | null;
  origin: string | null;
  referer: string | null;
  ruleId: string | null;
  ruleMessage: string | null;
  metadata: Record<string, unknown>;
  raw: Record<string, unknown>;
  alertId: string | null;
  createdAt: string;
}

export interface SecurityEventFilter {
  eventType?: string;
  severity?: string;
  source?: string;
  ip?: string;
  userId?: string;
  path?: string;
  status?: number;
  from?: Date;
  to?: Date;
  page?: number;
  pageSize?: number;
}

export interface SecurityAlertRecord {
  id: string;
  alertType: string;
  severity: string;
  status: SecurityAlertStatus;
  ruleId: string;
  targetType: string;
  targetValue: string;
  summary: string;
  suggestedAction: string | null;
  eventCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  evidence: Record<string, unknown>;
  fingerprint: string;
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SecurityAlertInput {
  alertType: string;
  severity: SecuritySeverity | string;
  ruleId: string;
  targetType: string;
  targetValue: string;
  summary: string;
  suggestedAction?: string | null;
  eventCount: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  evidence?: Record<string, unknown>;
  fingerprint: string;
}

export interface SecurityAlertFilter {
  alertType?: string;
  severity?: string;
  status?: SecurityAlertStatus;
  targetType?: string;
  targetValue?: string;
  ruleId?: string;
  from?: Date;
  to?: Date;
  page?: number;
  pageSize?: number;
}

export interface SecurityActionRecord {
  id: string;
  actionType: string;
  targetType: string;
  targetValue: string;
  sourceAlertId: string | null;
  reason: string;
  status: SecurityActionStatus;
  ttlSeconds: number | null;
  expiresAt: string | null;
  createdBy: string | null;
  approvedBy: string | null;
  executedAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface SecurityActionInput {
  actionType: string;
  targetType: string;
  targetValue: string;
  sourceAlertId?: string | null;
  reason: string;
  ttlSeconds?: number | null;
  createdBy?: string | null;
  metadata?: Record<string, unknown>;
}

export interface SecurityActionFilter {
  actionType?: string;
  targetType?: string;
  targetValue?: string;
  status?: SecurityActionStatus;
  page?: number;
  pageSize?: number;
}

export interface SecurityActionReceiptRecord {
  id: string;
  actionId: string;
  executor: string;
  status: string;
  detail: string | null;
  raw: Record<string, unknown>;
  observedAt: string;
}

export interface SecurityActionReceiptInput {
  actionId: string;
  executor: string;
  status: string;
  detail?: string | null;
  raw?: Record<string, unknown>;
  observedAt?: Date;
}

const memoryState = {
  events: [] as SecurityEventRecord[],
  alerts: [] as SecurityAlertRecord[],
  actions: [] as SecurityActionRecord[],
  receipts: [] as SecurityActionReceiptRecord[],
};

let lastSecurityEventPruneAt = 0;

function normalizePage(value: number | undefined, fallback: number) {
  if (!value || Number.isNaN(value) || value <= 0) return fallback;
  return Math.floor(value);
}

function normalizePageSize(value: number | undefined, fallback: number, max = 200) {
  const next = normalizePage(value, fallback);
  return Math.min(next, max);
}

function toIso(value: Date | null | undefined) {
  return value ? value.toISOString() : null;
}

function asRecord(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {} as Record<string, unknown>;
  }
  return value as Record<string, unknown>;
}

function normalizeUuid(value: string | null | undefined) {
  if (!value) return null;
  const trimmed = value.trim();
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  return null;
}

function mapSecurityEventRow(
  row: typeof securityEvents.$inferSelect,
): SecurityEventRecord {
  return {
    id: row.id,
    source: row.source,
    eventType: row.eventType,
    severity: row.severity,
    ip: row.ip,
    userId: row.userId,
    method: row.method,
    path: row.path,
    status: row.status,
    userAgent: row.userAgent,
    requestId: row.requestId,
    origin: row.origin,
    referer: row.referer,
    ruleId: row.ruleId,
    ruleMessage: row.ruleMessage,
    metadata: asRecord(row.metadataJson),
    raw: asRecord(row.rawJson),
    alertId: row.alertId,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapSecurityAlertRow(
  row: typeof securityAlerts.$inferSelect,
): SecurityAlertRecord {
  return {
    id: row.id,
    alertType: row.alertType,
    severity: row.severity,
    status: row.status as SecurityAlertStatus,
    ruleId: row.ruleId,
    targetType: row.targetType,
    targetValue: row.targetValue,
    summary: row.summary,
    suggestedAction: row.suggestedAction,
    eventCount: row.eventCount,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    evidence: asRecord(row.evidenceJson),
    fingerprint: row.fingerprint,
    acknowledgedBy: row.acknowledgedBy,
    acknowledgedAt: toIso(row.acknowledgedAt),
    resolvedBy: row.resolvedBy,
    resolvedAt: toIso(row.resolvedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapSecurityActionRow(
  row: typeof securityActions.$inferSelect,
): SecurityActionRecord {
  return {
    id: row.id,
    actionType: row.actionType,
    targetType: row.targetType,
    targetValue: row.targetValue,
    sourceAlertId: row.sourceAlertId,
    reason: row.reason,
    status: row.status as SecurityActionStatus,
    ttlSeconds: row.ttlSeconds,
    expiresAt: toIso(row.expiresAt),
    createdBy: row.createdBy,
    approvedBy: row.approvedBy,
    executedAt: toIso(row.executedAt),
    metadata: asRecord(row.metadataJson),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapSecurityActionReceiptRow(
  row: typeof securityActionReceipts.$inferSelect,
): SecurityActionReceiptRecord {
  return {
    id: row.id,
    actionId: row.actionId,
    executor: row.executor,
    status: row.status,
    detail: row.detail,
    raw: asRecord(row.rawJson),
    observedAt: row.observedAt.toISOString(),
  };
}

export async function emitSecurityEvent(input: SecurityEventInput) {
  const now = input.createdAt ?? new Date();
  await pruneOldSecurityEvents(now);
  const payload = {
    source: input.source.trim(),
    eventType: input.eventType.trim(),
    severity: (input.severity ?? "info").trim(),
    ip: input.ip ?? null,
    userId: normalizeUuid(input.userId ?? null),
    method: input.method ?? null,
    path: input.path ?? null,
    status: input.status ?? null,
    userAgent: input.userAgent ?? null,
    requestId: input.requestId ?? null,
    origin: input.origin ?? null,
    referer: input.referer ?? null,
    ruleId: input.ruleId ?? null,
    ruleMessage: input.ruleMessage ?? null,
    metadataJson: input.metadata ?? {},
    rawJson: input.raw ?? {},
    alertId: input.alertId ?? null,
    createdAt: now,
  };

  if (!isDatabaseConfigured()) {
    const record: SecurityEventRecord = {
      id: randomUUID(),
      source: payload.source,
      eventType: payload.eventType,
      severity: payload.severity,
      ip: payload.ip,
      userId: payload.userId,
      method: payload.method,
      path: payload.path,
      status: payload.status,
      userAgent: payload.userAgent,
      requestId: payload.requestId,
      origin: payload.origin,
      referer: payload.referer,
      ruleId: payload.ruleId,
      ruleMessage: payload.ruleMessage,
      metadata: payload.metadataJson as Record<string, unknown>,
      raw: payload.rawJson as Record<string, unknown>,
      alertId: payload.alertId,
      createdAt: now.toISOString(),
    };
    memoryState.events.push(record);
    return record;
  }

  const db = getDb();
  const [row] = await db.insert(securityEvents).values(payload).returning();
  return mapSecurityEventRow(row);
}

export async function listSecurityEvents(filter: SecurityEventFilter = {}) {
  await pruneOldSecurityEvents();
  const page = normalizePage(filter.page, 1);
  const pageSize = normalizePageSize(filter.pageSize, 20);

  if (!isDatabaseConfigured()) {
    let items = [...memoryState.events];
    const pathFilter = filter.path;
    if (filter.eventType) items = items.filter((item) => item.eventType === filter.eventType);
    if (filter.severity) items = items.filter((item) => item.severity === filter.severity);
    if (filter.source) items = items.filter((item) => item.source === filter.source);
    if (filter.ip) items = items.filter((item) => item.ip === filter.ip);
    if (filter.userId) items = items.filter((item) => item.userId === filter.userId);
    if (pathFilter) items = items.filter((item) => item.path?.includes(pathFilter) ?? false);
    if (filter.status !== undefined) items = items.filter((item) => item.status === filter.status);
    if (filter.from) {
      const fromTs = filter.from.getTime();
      items = items.filter((item) => new Date(item.createdAt).getTime() >= fromTs);
    }
    if (filter.to) {
      const toTs = filter.to.getTime();
      items = items.filter((item) => new Date(item.createdAt).getTime() <= toTs);
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const total = items.length;
    const start = (page - 1) * pageSize;
    return {
      total,
      page,
      pageSize,
      items: items.slice(start, start + pageSize),
    };
  }

  const db = getDb();
  const conditions: SQL[] = [];
  if (filter.eventType) conditions.push(eq(securityEvents.eventType, filter.eventType));
  if (filter.severity) conditions.push(eq(securityEvents.severity, filter.severity));
  if (filter.source) conditions.push(eq(securityEvents.source, filter.source));
  if (filter.ip) conditions.push(eq(securityEvents.ip, filter.ip));
  if (filter.userId) conditions.push(eq(securityEvents.userId, filter.userId));
  if (filter.path) conditions.push(sql`${securityEvents.path} ILIKE ${`%${filter.path}%`}`);
  if (filter.status !== undefined) conditions.push(eq(securityEvents.status, filter.status));
  if (filter.from) conditions.push(gte(securityEvents.createdAt, filter.from));
  if (filter.to) conditions.push(lte(securityEvents.createdAt, filter.to));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const totalRows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(securityEvents)
    .where(where);
  const rows = await db
    .select()
    .from(securityEvents)
    .where(where)
    .orderBy(desc(securityEvents.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return {
    total: totalRows[0]?.count ?? 0,
    page,
    pageSize,
    items: rows.map(mapSecurityEventRow),
  };
}

export async function getSecurityEventById(id: string) {
  await pruneOldSecurityEvents();
  if (!isDatabaseConfigured()) {
    return memoryState.events.find((item) => item.id === id) ?? null;
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(securityEvents)
    .where(eq(securityEvents.id, id))
    .limit(1);
  if (rows.length === 0) return null;
  return mapSecurityEventRow(rows[0]);
}

export async function listRecentSecurityEvents(since: Date) {
  await pruneOldSecurityEvents();
  if (!isDatabaseConfigured()) {
    return memoryState.events.filter(
      (item) => new Date(item.createdAt).getTime() >= since.getTime(),
    );
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(securityEvents)
    .where(gte(securityEvents.createdAt, since))
    .orderBy(desc(securityEvents.createdAt));
  return rows.map(mapSecurityEventRow);
}

async function pruneOldSecurityEvents(now = new Date()) {
  if (now.getTime() - lastSecurityEventPruneAt < SECURITY_EVENT_PRUNE_INTERVAL_MS) {
    return;
  }

  const cutoff = new Date(now.getTime() - SECURITY_EVENT_RETENTION_MS);
  lastSecurityEventPruneAt = now.getTime();

  if (!isDatabaseConfigured()) {
    memoryState.events = memoryState.events.filter(
      (item) => new Date(item.createdAt).getTime() >= cutoff.getTime(),
    );
    return;
  }

  const db = getDb();
  await db.delete(securityEvents).where(lt(securityEvents.createdAt, cutoff));
}

export async function upsertSecurityAlert(input: SecurityAlertInput) {
  if (!isDatabaseConfigured()) {
    const existing = memoryState.alerts.find(
      (item) => item.fingerprint === input.fingerprint,
    );
    if (existing) {
      existing.alertType = input.alertType;
      existing.severity = input.severity;
      existing.ruleId = input.ruleId;
      existing.targetType = input.targetType;
      existing.targetValue = input.targetValue;
      existing.summary = input.summary;
      existing.suggestedAction = input.suggestedAction ?? null;
      existing.eventCount = input.eventCount;
      existing.firstSeenAt = input.firstSeenAt.toISOString();
      existing.lastSeenAt = input.lastSeenAt.toISOString();
      existing.evidence = input.evidence ?? {};
      existing.updatedAt = new Date().toISOString();
      return existing;
    }

    const created: SecurityAlertRecord = {
      id: randomUUID(),
      alertType: input.alertType,
      severity: input.severity,
      status: "new",
      ruleId: input.ruleId,
      targetType: input.targetType,
      targetValue: input.targetValue,
      summary: input.summary,
      suggestedAction: input.suggestedAction ?? null,
      eventCount: input.eventCount,
      firstSeenAt: input.firstSeenAt.toISOString(),
      lastSeenAt: input.lastSeenAt.toISOString(),
      evidence: input.evidence ?? {},
      fingerprint: input.fingerprint,
      acknowledgedBy: null,
      acknowledgedAt: null,
      resolvedBy: null,
      resolvedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    memoryState.alerts.push(created);
    return created;
  }

  const db = getDb();
  const existing = await db
    .select()
    .from(securityAlerts)
    .where(eq(securityAlerts.fingerprint, input.fingerprint))
    .limit(1);

  if (existing.length > 0) {
    const [updated] = await db
      .update(securityAlerts)
      .set({
        alertType: input.alertType,
        severity: input.severity,
        ruleId: input.ruleId,
        targetType: input.targetType,
        targetValue: input.targetValue,
        summary: input.summary,
        suggestedAction: input.suggestedAction ?? null,
        eventCount: input.eventCount,
        firstSeenAt: input.firstSeenAt,
        lastSeenAt: input.lastSeenAt,
        evidenceJson: input.evidence ?? {},
        updatedAt: new Date(),
      })
      .where(eq(securityAlerts.id, existing[0].id))
      .returning();
    return mapSecurityAlertRow(updated);
  }

  const [inserted] = await db
    .insert(securityAlerts)
    .values({
      alertType: input.alertType,
      severity: input.severity,
      status: "new",
      ruleId: input.ruleId,
      targetType: input.targetType,
      targetValue: input.targetValue,
      summary: input.summary,
      suggestedAction: input.suggestedAction ?? null,
      eventCount: input.eventCount,
      firstSeenAt: input.firstSeenAt,
      lastSeenAt: input.lastSeenAt,
      evidenceJson: input.evidence ?? {},
      fingerprint: input.fingerprint,
    })
    .returning();
  return mapSecurityAlertRow(inserted);
}

export async function listSecurityAlerts(filter: SecurityAlertFilter = {}) {
  const page = normalizePage(filter.page, 1);
  const pageSize = normalizePageSize(filter.pageSize, 20);

  if (!isDatabaseConfigured()) {
    let items = [...memoryState.alerts];
    if (filter.alertType) items = items.filter((item) => item.alertType === filter.alertType);
    if (filter.severity) items = items.filter((item) => item.severity === filter.severity);
    if (filter.status) items = items.filter((item) => item.status === filter.status);
    if (filter.targetType) items = items.filter((item) => item.targetType === filter.targetType);
    if (filter.targetValue) items = items.filter((item) => item.targetValue === filter.targetValue);
    if (filter.ruleId) items = items.filter((item) => item.ruleId === filter.ruleId);
    if (filter.from) {
      const fromTs = filter.from.getTime();
      items = items.filter((item) => new Date(item.createdAt).getTime() >= fromTs);
    }
    if (filter.to) {
      const toTs = filter.to.getTime();
      items = items.filter((item) => new Date(item.createdAt).getTime() <= toTs);
    }
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const total = items.length;
    const start = (page - 1) * pageSize;
    return {
      total,
      page,
      pageSize,
      items: items.slice(start, start + pageSize),
    };
  }

  const db = getDb();
  const conditions: SQL[] = [];
  if (filter.alertType) conditions.push(eq(securityAlerts.alertType, filter.alertType));
  if (filter.severity) conditions.push(eq(securityAlerts.severity, filter.severity));
  if (filter.status) conditions.push(eq(securityAlerts.status, filter.status));
  if (filter.targetType) conditions.push(eq(securityAlerts.targetType, filter.targetType));
  if (filter.targetValue) conditions.push(eq(securityAlerts.targetValue, filter.targetValue));
  if (filter.ruleId) conditions.push(eq(securityAlerts.ruleId, filter.ruleId));
  if (filter.from) conditions.push(gte(securityAlerts.createdAt, filter.from));
  if (filter.to) conditions.push(lte(securityAlerts.createdAt, filter.to));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const totalRows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(securityAlerts)
    .where(where);
  const rows = await db
    .select()
    .from(securityAlerts)
    .where(where)
    .orderBy(desc(securityAlerts.updatedAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return {
    total: totalRows[0]?.count ?? 0,
    page,
    pageSize,
    items: rows.map(mapSecurityAlertRow),
  };
}

export async function getSecurityAlertById(id: string) {
  if (!isDatabaseConfigured()) {
    return memoryState.alerts.find((item) => item.id === id) ?? null;
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(securityAlerts)
    .where(eq(securityAlerts.id, id))
    .limit(1);
  if (rows.length === 0) return null;
  return mapSecurityAlertRow(rows[0]);
}

export async function updateSecurityAlertStatus(input: {
  id: string;
  status: SecurityAlertStatus;
  actorUserId?: string | null;
}) {
  if (!isDatabaseConfigured()) {
    const target = memoryState.alerts.find((item) => item.id === input.id);
    if (!target) return null;
    target.status = input.status;
    if (input.status === "ack") {
      target.acknowledgedBy = input.actorUserId ?? null;
      target.acknowledgedAt = new Date().toISOString();
    }
    if (input.status === "resolved") {
      target.resolvedBy = input.actorUserId ?? null;
      target.resolvedAt = new Date().toISOString();
    }
    target.updatedAt = new Date().toISOString();
    return target;
  }

  const db = getDb();
  const updatePayload: Partial<typeof securityAlerts.$inferInsert> = {
    status: input.status,
    updatedAt: new Date(),
  };
  if (input.status === "ack") {
    updatePayload.acknowledgedBy = input.actorUserId ?? null;
    updatePayload.acknowledgedAt = new Date();
  }
  if (input.status === "resolved") {
    updatePayload.resolvedBy = input.actorUserId ?? null;
    updatePayload.resolvedAt = new Date();
  }
  const [row] = await db
    .update(securityAlerts)
    .set(updatePayload)
    .where(eq(securityAlerts.id, input.id))
    .returning();
  return row ? mapSecurityAlertRow(row) : null;
}

export async function createSecurityAction(input: SecurityActionInput) {
  const now = new Date();
  const expiresAt =
    input.ttlSeconds && input.ttlSeconds > 0
      ? new Date(now.getTime() + input.ttlSeconds * 1000)
      : null;

  if (!isDatabaseConfigured()) {
    const created: SecurityActionRecord = {
      id: randomUUID(),
      actionType: input.actionType,
      targetType: input.targetType,
      targetValue: input.targetValue,
      sourceAlertId: input.sourceAlertId ?? null,
      reason: input.reason,
      status: "pending",
      ttlSeconds: input.ttlSeconds ?? null,
      expiresAt: expiresAt?.toISOString() ?? null,
      createdBy: input.createdBy ?? null,
      approvedBy: null,
      executedAt: null,
      metadata: input.metadata ?? {},
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    memoryState.actions.push(created);
    return created;
  }

  const db = getDb();
  const [row] = await db
    .insert(securityActions)
    .values({
      actionType: input.actionType,
      targetType: input.targetType,
      targetValue: input.targetValue,
      sourceAlertId: input.sourceAlertId ?? null,
      reason: input.reason,
      status: "pending",
      ttlSeconds: input.ttlSeconds ?? null,
      expiresAt,
      createdBy: input.createdBy ?? null,
      metadataJson: input.metadata ?? {},
    })
    .returning();
  return mapSecurityActionRow(row);
}

export async function listSecurityActions(filter: SecurityActionFilter = {}) {
  const page = normalizePage(filter.page, 1);
  const pageSize = normalizePageSize(filter.pageSize, 20);

  if (!isDatabaseConfigured()) {
    let items = [...memoryState.actions];
    if (filter.actionType) items = items.filter((item) => item.actionType === filter.actionType);
    if (filter.status) items = items.filter((item) => item.status === filter.status);
    if (filter.targetType) items = items.filter((item) => item.targetType === filter.targetType);
    if (filter.targetValue) items = items.filter((item) => item.targetValue === filter.targetValue);
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const total = items.length;
    const start = (page - 1) * pageSize;
    return {
      total,
      page,
      pageSize,
      items: items.slice(start, start + pageSize),
    };
  }

  const db = getDb();
  const conditions: SQL[] = [];
  if (filter.actionType) conditions.push(eq(securityActions.actionType, filter.actionType));
  if (filter.status) conditions.push(eq(securityActions.status, filter.status));
  if (filter.targetType) conditions.push(eq(securityActions.targetType, filter.targetType));
  if (filter.targetValue) conditions.push(eq(securityActions.targetValue, filter.targetValue));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const totalRows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(securityActions)
    .where(where);
  const rows = await db
    .select()
    .from(securityActions)
    .where(where)
    .orderBy(desc(securityActions.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return {
    total: totalRows[0]?.count ?? 0,
    page,
    pageSize,
    items: rows.map(mapSecurityActionRow),
  };
}

export async function getSecurityActionById(id: string) {
  if (!isDatabaseConfigured()) {
    return memoryState.actions.find((item) => item.id === id) ?? null;
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(securityActions)
    .where(eq(securityActions.id, id))
    .limit(1);
  if (rows.length === 0) return null;
  return mapSecurityActionRow(rows[0]);
}

export async function updateSecurityAction(input: {
  id: string;
  status?: SecurityActionStatus;
  approvedBy?: string | null;
  executedAt?: Date | null;
  metadata?: Record<string, unknown>;
}) {
  if (!isDatabaseConfigured()) {
    const target = memoryState.actions.find((item) => item.id === input.id);
    if (!target) return null;
    if (input.status) target.status = input.status;
    if (input.approvedBy !== undefined) target.approvedBy = input.approvedBy;
    if (input.executedAt !== undefined) target.executedAt = input.executedAt?.toISOString() ?? null;
    if (input.metadata) target.metadata = input.metadata;
    target.updatedAt = new Date().toISOString();
    return target;
  }

  const db = getDb();
  const payload: Partial<typeof securityActions.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (input.status) payload.status = input.status;
  if (input.approvedBy !== undefined) payload.approvedBy = input.approvedBy;
  if (input.executedAt !== undefined) payload.executedAt = input.executedAt;
  if (input.metadata) payload.metadataJson = input.metadata;
  const [row] = await db
    .update(securityActions)
    .set(payload)
    .where(eq(securityActions.id, input.id))
    .returning();
  return row ? mapSecurityActionRow(row) : null;
}

export async function createSecurityActionReceipt(
  input: SecurityActionReceiptInput,
) {
  const observedAt = input.observedAt ?? new Date();
  if (!isDatabaseConfigured()) {
    const receipt: SecurityActionReceiptRecord = {
      id: randomUUID(),
      actionId: input.actionId,
      executor: input.executor,
      status: input.status,
      detail: input.detail ?? null,
      raw: input.raw ?? {},
      observedAt: observedAt.toISOString(),
    };
    memoryState.receipts.push(receipt);
    return receipt;
  }

  const db = getDb();
  const [row] = await db
    .insert(securityActionReceipts)
    .values({
      actionId: input.actionId,
      executor: input.executor,
      status: input.status,
      detail: input.detail ?? null,
      rawJson: input.raw ?? {},
      observedAt,
    })
    .returning();
  return mapSecurityActionReceiptRow(row);
}

export async function listSecurityActionReceipts(actionId: string) {
  if (!isDatabaseConfigured()) {
    return memoryState.receipts
      .filter((item) => item.actionId === actionId)
      .sort((a, b) => b.observedAt.localeCompare(a.observedAt));
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(securityActionReceipts)
    .where(eq(securityActionReceipts.actionId, actionId))
    .orderBy(desc(securityActionReceipts.observedAt));
  return rows.map(mapSecurityActionReceiptRow);
}

export async function listSecurityActionReceiptsByActionIds(actionIds: string[]) {
  if (actionIds.length === 0) {
    return [];
  }

  if (!isDatabaseConfigured()) {
    return memoryState.receipts
      .filter((item) => actionIds.includes(item.actionId))
      .sort((a, b) => b.observedAt.localeCompare(a.observedAt));
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(securityActionReceipts)
    .where(inArray(securityActionReceipts.actionId, actionIds))
    .orderBy(desc(securityActionReceipts.observedAt));
  return rows.map(mapSecurityActionReceiptRow);
}

export async function listSecurityEventsByActionWindow(input: {
  userId: string;
  from: Date;
  to: Date;
}) {
  if (!isDatabaseConfigured()) {
    return memoryState.events.filter((item) => {
      if (item.userId !== input.userId) return false;
      const ts = new Date(item.createdAt).getTime();
      return ts >= input.from.getTime() && ts <= input.to.getTime();
    });
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(securityEvents)
    .where(
      and(
        eq(securityEvents.userId, input.userId),
        gte(securityEvents.createdAt, input.from),
        lte(securityEvents.createdAt, input.to),
      ),
    )
    .orderBy(desc(securityEvents.createdAt));
  return rows.map(mapSecurityEventRow);
}
