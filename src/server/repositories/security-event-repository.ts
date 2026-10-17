import { escapeLikePattern } from "@/lib/search";
import { securityEvents } from "@/lib/db/schema";
import type {
  SecurityEventRecord,
  SecurityEventInput,
  SecurityEventFilter,
} from "@/lib/security/types";
import {
  asRecord,
  normalizeUuid,
  memoryState,
  normalizePage,
  normalizePageSize,
} from "./security-repository-shared";
import { isDemoDataEnabled } from "@/lib/db/config";
import { randomUUID } from "node:crypto";
import { getDb } from "@/lib/db/client";
import { normalizeValidIp } from "@/lib/security/ip-utils";
import { safeRegisterIpGeo } from "./security-ip-geo-repository";
import type { SQL } from "drizzle-orm";
import { eq, sql, gte, lte, and, desc, lt } from "drizzle-orm";

const SECURITY_EVENT_RETENTION_MS = 24 * 60 * 60 * 1000;

const SECURITY_EVENT_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

let lastSecurityEventPruneAt = 0;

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

export async function emitSecurityEvent(input: SecurityEventInput) {
  const now = input.createdAt ?? new Date();
  await pruneOldSecurityEvents(now);
  const payload = {
    source: input.source.trim(),
    eventType: input.eventType.trim(),
    severity: (input.severity ?? "info").trim(),
    ip: normalizeValidIp(input.ip),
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

  if (isDemoDataEnabled()) {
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
  await safeRegisterIpGeo(payload.ip);
  return mapSecurityEventRow(row);
}

export async function listSecurityEvents(filter: SecurityEventFilter = {}) {
  await pruneOldSecurityEvents();
  const page = normalizePage(filter.page, 1);
  const pageSize = normalizePageSize(filter.pageSize, 20);

  if (isDemoDataEnabled()) {
    let items = [...memoryState.events];
    const pathFilter = filter.path;
    if (filter.eventType)
      items = items.filter((item) => item.eventType === filter.eventType);
    if (filter.severity)
      items = items.filter((item) => item.severity === filter.severity);
    if (filter.source)
      items = items.filter((item) => item.source === filter.source);
    if (filter.ip) items = items.filter((item) => item.ip === filter.ip);
    if (filter.userId)
      items = items.filter((item) => item.userId === filter.userId);
    if (pathFilter)
      items = items.filter((item) => item.path?.includes(pathFilter) ?? false);
    if (filter.status !== undefined)
      items = items.filter((item) => item.status === filter.status);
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
  if (filter.eventType)
    conditions.push(eq(securityEvents.eventType, filter.eventType));
  if (filter.severity)
    conditions.push(eq(securityEvents.severity, filter.severity));
  if (filter.source) conditions.push(eq(securityEvents.source, filter.source));
  if (filter.ip) conditions.push(eq(securityEvents.ip, filter.ip));
  if (filter.userId) conditions.push(eq(securityEvents.userId, filter.userId));
  if (filter.path)
    conditions.push(sql`${securityEvents.path} ILIKE ${`%${escapeLikePattern(filter.path)}%`} ESCAPE '!'`);
  if (filter.status !== undefined)
    conditions.push(eq(securityEvents.status, filter.status));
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
  if (isDemoDataEnabled()) {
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
  if (isDemoDataEnabled()) {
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
  if (
    now.getTime() - lastSecurityEventPruneAt <
    SECURITY_EVENT_PRUNE_INTERVAL_MS
  ) {
    return;
  }

  const cutoff = new Date(now.getTime() - SECURITY_EVENT_RETENTION_MS);
  lastSecurityEventPruneAt = now.getTime();

  if (isDemoDataEnabled()) {
    memoryState.events = memoryState.events.filter(
      (item) => new Date(item.createdAt).getTime() >= cutoff.getTime(),
    );
    return;
  }

  const db = getDb();
  await db.delete(securityEvents).where(lt(securityEvents.createdAt, cutoff));
}

export async function listSecurityEventsByActionWindow(input: {
  userId: string;
  from: Date;
  to: Date;
}) {
  if (isDemoDataEnabled()) {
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
