import { and, asc, desc, eq, gte, inArray, lte, type SQL } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { apiErrorLogs, eventLogs } from "@/lib/db/schema";

export interface EventLogInput {
  userId?: string | null;
  sessionId?: string | null;
  eventType: string;
  targetType?: string | null;
  targetId?: string | null;
  sourcePage?: string | null;
  referrer?: string | null;
  metadata?: Record<string, unknown>;
  createdAt?: Date;
}

export interface EventLogFilter {
  eventTypes?: string[];
  targetType?: string;
  targetId?: string;
  from?: Date;
  to?: Date;
}

export interface ApiErrorLogInput {
  requestId?: string | null;
  scope: string;
  method?: string | null;
  path?: string | null;
  userId?: string | null;
  statusCode?: number | null;
  errorName: string;
  errorMessage: string;
  detail?: Record<string, unknown>;
  createdAt?: Date;
}

export interface EventLogRecord {
  id: string;
  userId: string | null;
  sessionId: string | null;
  eventType: string;
  targetType: string | null;
  targetId: string | null;
  sourcePage: string | null;
  referrer: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ApiErrorLogRecord {
  id: string;
  requestId: string | null;
  scope: string;
  method: string | null;
  path: string | null;
  userId: string | null;
  statusCode: number | null;
  errorName: string;
  errorMessage: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export async function trackEvent(input: EventLogInput) {
  if (!isDatabaseConfigured()) {
    return;
  }

  const db = getDb();
  await db.insert(eventLogs).values({
    userId: input.userId ?? null,
    sessionId: input.sessionId ?? null,
    eventType: input.eventType,
    targetType: input.targetType ?? null,
    targetId: input.targetId ?? null,
    sourcePage: input.sourcePage ?? null,
    referrer: input.referrer ?? null,
    metadataJson: input.metadata ?? {},
    createdAt: input.createdAt ?? new Date(),
  });
}

export async function listEventLogs(filter: EventLogFilter = {}) {
  if (!isDatabaseConfigured()) {
    return [];
  }

  const db = getDb();
  const conditions: SQL[] = [];

  if (filter.eventTypes && filter.eventTypes.length > 0) {
    conditions.push(inArray(eventLogs.eventType, filter.eventTypes));
  }
  if (filter.targetType) {
    conditions.push(eq(eventLogs.targetType, filter.targetType));
  }
  if (filter.targetId) {
    conditions.push(eq(eventLogs.targetId, filter.targetId));
  }
  if (filter.from) {
    conditions.push(gte(eventLogs.createdAt, filter.from));
  }
  if (filter.to) {
    conditions.push(lte(eventLogs.createdAt, filter.to));
  }

  const rows = await db
    .select({
      id: eventLogs.id,
      userId: eventLogs.userId,
      sessionId: eventLogs.sessionId,
      eventType: eventLogs.eventType,
      targetType: eventLogs.targetType,
      targetId: eventLogs.targetId,
      sourcePage: eventLogs.sourcePage,
      referrer: eventLogs.referrer,
      metadata: eventLogs.metadataJson,
      createdAt: eventLogs.createdAt,
    })
    .from(eventLogs)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(asc(eventLogs.createdAt));

  return rows.map<EventLogRecord>((row) => ({
    id: row.id,
    userId: row.userId,
    sessionId: row.sessionId,
    eventType: row.eventType,
    targetType: row.targetType,
    targetId: row.targetId,
    sourcePage: row.sourcePage,
    referrer: row.referrer,
    metadata: (row.metadata ?? {}) as Record<string, unknown>,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function logApiError(input: ApiErrorLogInput) {
  if (!isDatabaseConfigured()) {
    return;
  }

  const db = getDb();
  await db.insert(apiErrorLogs).values({
    requestId: input.requestId ?? null,
    scope: input.scope,
    method: input.method ?? null,
    path: input.path ?? null,
    userId: input.userId ?? null,
    statusCode: input.statusCode ?? null,
    errorName: input.errorName,
    errorMessage: input.errorMessage,
    detailJson: input.detail ?? {},
    createdAt: input.createdAt ?? new Date(),
  });
}

export async function listApiErrorLogs(limit = 50) {
  if (!isDatabaseConfigured()) {
    return [];
  }

  const db = getDb();
  const rows = await db
    .select({
      id: apiErrorLogs.id,
      requestId: apiErrorLogs.requestId,
      scope: apiErrorLogs.scope,
      method: apiErrorLogs.method,
      path: apiErrorLogs.path,
      userId: apiErrorLogs.userId,
      statusCode: apiErrorLogs.statusCode,
      errorName: apiErrorLogs.errorName,
      errorMessage: apiErrorLogs.errorMessage,
      detail: apiErrorLogs.detailJson,
      createdAt: apiErrorLogs.createdAt,
    })
    .from(apiErrorLogs)
    .orderBy(desc(apiErrorLogs.createdAt))
    .limit(limit);

  return rows.map<ApiErrorLogRecord>((row) => ({
    id: row.id,
    requestId: row.requestId,
    scope: row.scope,
    method: row.method,
    path: row.path,
    userId: row.userId,
    statusCode: row.statusCode,
    errorName: row.errorName,
    errorMessage: row.errorMessage,
    detail: (row.detail ?? {}) as Record<string, unknown>,
    createdAt: row.createdAt.toISOString(),
  }));
}
