import { securityActions, securityActionReceipts, ipWhitelist } from "@/lib/db/schema";
import { canManageSecurityCenter } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { resolveCurrentSessionUser } from "@/lib/auth/operator-session";
import { normalizeCidrInput } from "@/lib/security/ip-utils";
import { invalidateIpWhitelistCache } from "./security-access-policy-repository";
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

export class SecurityActionExecutionError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

/** The effect, state transition and mandatory audit receipt commit together. */
export async function applySecurityAction(input: {
  id: string;
  operation: "execute" | "rollback";
  actor: SessionUser;
  detail?: string;
}) {
  const result = await getDb().transaction(async tx => {
    await tx.execute(sql`set local lock_timeout = '5s'`);
    await tx.execute(sql`set local statement_timeout = '10s'`);
    const [row] = await tx.select().from(securityActions).where(eq(securityActions.id, input.id)).for("update");
    if (!row) throw new SecurityActionExecutionError(404, "动作不存在");
    const actor = input.actor.id ? await resolveCurrentSessionUser(input.actor.id, input.actor.sessionVersion ?? 0, tx) : undefined;
    if (!actor || !canManageSecurityCenter(actor) || (input.actor.sessionExpiresAt !== undefined && input.actor.sessionExpiresAt <= Date.now())) {
      throw new SecurityActionExecutionError(403, "当前会话无权执行安全动作。");
    }
    if (row.actionType !== "allow_ip" || row.targetType !== "ip") {
      throw new SecurityActionExecutionError(501, "该安全动作尚未配置真实执行器，未执行任何变更。");
    }
    const expectedStatus = input.operation === "execute" ? "pending" : "success";
    if (row.status !== expectedStatus) throw new SecurityActionExecutionError(409, "动作状态已改变，请刷新后重试。");
    const now = new Date();
    const metadata = { ...asRecord(row.metadataJson) };
    const cidr = normalizeCidrInput(row.targetValue);
    if (!cidr) throw new SecurityActionExecutionError(409, "动作目标无效。");
    if (input.operation === "execute") {
      if (!row.createdBy || row.createdBy === actor.id) {
        throw new SecurityActionExecutionError(403, "请由另一位安全管理员复核并执行放行动作。");
      }
      if (!row.ttlSeconds || row.ttlSeconds < 1 || row.ttlSeconds > 86400 || !row.expiresAt || row.expiresAt <= now || row.expiresAt.getTime() > row.createdAt.getTime() + row.ttlSeconds * 1000) {
        throw new SecurityActionExecutionError(409, "放行动作须具有未到期且不超过 24 小时的有效期。");
      }
      const [entry] = await tx.insert(ipWhitelist).values({
        ipCidr: cidr, remark: `security action ${row.id}: ${row.reason}`.slice(0, 500),
        enabled: true, expiresAt: row.expiresAt, createdBy: actor.id!,
      }).onConflictDoNothing().returning();
      if (!entry) throw new SecurityActionExecutionError(409, "目标已有白名单，请先复核现有条目。");
      metadata.whitelist_entry_id = entry.id;
      metadata.executed_by = actor.id;
      metadata.executed_at = now.toISOString();
    } else {
      const entryId = Number(metadata.whitelist_entry_id);
      if (!Number.isSafeInteger(entryId) || entryId <= 0) throw new SecurityActionExecutionError(409, "动作缺少白名单执行凭据，无法安全回滚。");
      const deleted = await tx.delete(ipWhitelist).where(and(
        eq(ipWhitelist.id, entryId), eq(ipWhitelist.ipCidr, cidr),
        eq(ipWhitelist.remark, `security action ${row.id}: ${row.reason}`.slice(0, 500)),
      )).returning({ id: ipWhitelist.id });
      if (!deleted.length) throw new SecurityActionExecutionError(409, "关联白名单不存在或已改变，未标记为已回滚。");
      metadata.rollback_by = actor.id;
      metadata.rollback_at = now.toISOString();
    }
    const status = input.operation === "execute" ? "success" : "rolled_back";
    const [updated] = await tx.update(securityActions).set({
      status, metadataJson: metadata, updatedAt: now, ruleProcessedAt: null,
      ...(input.operation === "execute" ? { approvedBy: actor.id, executedAt: now } : {}),
    }).where(eq(securityActions.id, row.id)).returning();
    const [receipt] = await tx.insert(securityActionReceipts).values({
      actionId: row.id, executor: "application", status,
      detail: input.detail ?? `manual ${input.operation}`,
      rawJson: { actorUserId: actor.id, actorRole: actor.role, createdBy: row.createdBy }, observedAt: now,
    }).returning();
    return { action: mapSecurityActionRow(updated), receipt: mapSecurityActionReceiptRow(receipt) };
  });
  invalidateIpWhitelistCache();
  return result;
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
      createdAt: now,
      updatedAt: now,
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
