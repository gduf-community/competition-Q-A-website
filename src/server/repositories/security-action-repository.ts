import { securityActions, securityActionReceipts } from "@/lib/db/schema";
import type {
  SecurityActionRecord,
  SecurityActionStatus,
  SecurityActionReceiptRecord,
  SecurityActionInput,
  SecurityActionFilter,
  SecurityActionReceiptInput,
} from "@/lib/security/types";
import {
  toIso,
  asRecord,
  memoryState,
  normalizePage,
  normalizePageSize,
} from "./security-repository-shared";
import { isDemoDataEnabled } from "@/lib/db/config";
import { randomUUID } from "node:crypto";
import { getDb } from "@/lib/db/client";
import type { SQL } from "drizzle-orm";
import { eq, and, sql, desc, inArray } from "drizzle-orm";

export function mapSecurityActionRow(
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

export async function createSecurityAction(input: SecurityActionInput) {
  const now = new Date();
  const expiresAt =
    input.ttlSeconds && input.ttlSeconds > 0
      ? new Date(now.getTime() + input.ttlSeconds * 1000)
      : null;

  if (isDemoDataEnabled()) {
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

  if (isDemoDataEnabled()) {
    let items = [...memoryState.actions];
    if (filter.actionType)
      items = items.filter((item) => item.actionType === filter.actionType);
    if (filter.status)
      items = items.filter((item) => item.status === filter.status);
    if (filter.targetType)
      items = items.filter((item) => item.targetType === filter.targetType);
    if (filter.targetValue)
      items = items.filter((item) => item.targetValue === filter.targetValue);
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
  if (filter.actionType)
    conditions.push(eq(securityActions.actionType, filter.actionType));
  if (filter.status) conditions.push(eq(securityActions.status, filter.status));
  if (filter.targetType)
    conditions.push(eq(securityActions.targetType, filter.targetType));
  if (filter.targetValue)
    conditions.push(eq(securityActions.targetValue, filter.targetValue));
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
  if (isDemoDataEnabled()) {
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
  if (isDemoDataEnabled()) {
    const target = memoryState.actions.find((item) => item.id === input.id);
    if (!target) return null;
    if (input.status) target.status = input.status;
    if (input.approvedBy !== undefined) target.approvedBy = input.approvedBy;
    if (input.executedAt !== undefined)
      target.executedAt = input.executedAt?.toISOString() ?? null;
    if (input.metadata) target.metadata = input.metadata;
    target.updatedAt = new Date().toISOString();
    return target;
  }

  const db = getDb();
  const payload: Partial<typeof securityActions.$inferInsert> = {
    updatedAt: new Date(),
    ruleProcessedAt: null,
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
  if (isDemoDataEnabled()) {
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
  if (isDemoDataEnabled()) {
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

export async function listSecurityActionReceiptsByActionIds(
  actionIds: string[],
) {
  if (actionIds.length === 0) {
    return [];
  }

  if (isDemoDataEnabled()) {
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
