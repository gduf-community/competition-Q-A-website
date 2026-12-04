import { securityAlerts } from "@/lib/db/schema";
import type {
  SecurityAlertRecord,
  SecurityAlertStatus,
  SecurityAlertInput,
  SecurityAlertFilter,
} from "@/lib/security/types";
import {
  asRecord,
  toIso,
  memoryState,
  normalizePage,
  normalizePageSize,
} from "./security-repository-shared";
import { isDemoDataEnabled } from "@/lib/db/config";
import { randomUUID } from "node:crypto";
import { getDb } from "@/lib/db/client";
import { eq, gte, lte, and, sql, desc } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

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

export async function upsertSecurityAlert(input: SecurityAlertInput) {
  if (isDemoDataEnabled()) {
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

/** Preserve acknowledgement/resolve state while atomically merging a processor batch. */
export async function upsertSecurityAlerts(inputs: SecurityAlertInput[], database?: Pick<ReturnType<typeof getDb>, "insert">) {
  const unique = [...new Map(inputs.map(input => [input.fingerprint, input])).values()];
  if (!unique.length) return [];
  if (isDemoDataEnabled()) return Promise.all(unique.map(input => upsertSecurityAlert(input)));
  const rows = await (database ?? getDb()).insert(securityAlerts).values(unique.map(input => ({
    alertType: input.alertType, severity: input.severity, status: "new", ruleId: input.ruleId,
    targetType: input.targetType, targetValue: input.targetValue, summary: input.summary,
    suggestedAction: input.suggestedAction ?? null, eventCount: input.eventCount,
    firstSeenAt: input.firstSeenAt, lastSeenAt: input.lastSeenAt, evidenceJson: input.evidence ?? {}, fingerprint: input.fingerprint,
  }))).onConflictDoUpdate({ target: securityAlerts.fingerprint, set: {
    alertType: sql`excluded.alert_type`, severity: sql`excluded.severity`, ruleId: sql`excluded.rule_id`,
    targetType: sql`excluded.target_type`, targetValue: sql`excluded.target_value`, summary: sql`excluded.summary`,
    suggestedAction: sql`excluded.suggested_action`, eventCount: sql`excluded.event_count`,
    firstSeenAt: sql`excluded.first_seen_at`, lastSeenAt: sql`excluded.last_seen_at`, evidenceJson: sql`excluded.evidence_json`, updatedAt: new Date(),
  }, setWhere: sql`(${securityAlerts.alertType}, ${securityAlerts.severity}, ${securityAlerts.ruleId}, ${securityAlerts.targetType}, ${securityAlerts.targetValue},
    ${securityAlerts.summary}, ${securityAlerts.suggestedAction}, ${securityAlerts.eventCount}, ${securityAlerts.firstSeenAt}, ${securityAlerts.lastSeenAt}, ${securityAlerts.evidenceJson})
    is distinct from (excluded.alert_type, excluded.severity, excluded.rule_id, excluded.target_type, excluded.target_value,
    excluded.summary, excluded.suggested_action, excluded.event_count, excluded.first_seen_at, excluded.last_seen_at, excluded.evidence_json)` }).returning();
  return rows.map(mapSecurityAlertRow);
}

export async function listSecurityAlerts(filter: SecurityAlertFilter = {}) {
  const page = normalizePage(filter.page, 1);
  const pageSize = normalizePageSize(filter.pageSize, 20);

  if (isDemoDataEnabled()) {
    let items = [...memoryState.alerts];
    if (filter.alertType)
      items = items.filter((item) => item.alertType === filter.alertType);
    if (filter.severity)
      items = items.filter((item) => item.severity === filter.severity);
    if (filter.status)
      items = items.filter((item) => item.status === filter.status);
    if (filter.targetType)
      items = items.filter((item) => item.targetType === filter.targetType);
    if (filter.targetValue)
      items = items.filter((item) => item.targetValue === filter.targetValue);
    if (filter.ruleId)
      items = items.filter((item) => item.ruleId === filter.ruleId);
    if (filter.from) {
      const fromTs = filter.from.getTime();
      items = items.filter(
        (item) => new Date(item.createdAt).getTime() >= fromTs,
      );
    }
    if (filter.to) {
      const toTs = filter.to.getTime();
      items = items.filter(
        (item) => new Date(item.createdAt).getTime() <= toTs,
      );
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
  if (filter.alertType)
    conditions.push(eq(securityAlerts.alertType, filter.alertType));
  if (filter.severity)
    conditions.push(eq(securityAlerts.severity, filter.severity));
  if (filter.status) conditions.push(eq(securityAlerts.status, filter.status));
  if (filter.targetType)
    conditions.push(eq(securityAlerts.targetType, filter.targetType));
  if (filter.targetValue)
    conditions.push(eq(securityAlerts.targetValue, filter.targetValue));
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
  if (isDemoDataEnabled()) {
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
  if (isDemoDataEnabled()) {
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
