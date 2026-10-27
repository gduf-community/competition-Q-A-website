import { and, asc, count, desc, eq, gte, inArray, lte, or, sql, type SQL } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { apiErrorLogs, competitionNotices, competitions, eventLogs, registrations, users } from "@/lib/db/schema";

/** Minimal, scoped inputs for the existing analytics DTO. Oversize datasets fail
 * closed rather than returning silently truncated statistics (#154 owns scaling).
 */
export async function getAdminAnalyticsData(competitionIds: string[] | null) {
  return getDb().transaction(async tx => {
    await tx.execute(sql`SET LOCAL statement_timeout = '2s'`);
    await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
    const scoped = <T extends typeof competitions.id | typeof registrations.competitionId | typeof competitionNotices.competitionId>(column: T) =>
      competitionIds === null ? undefined : competitionIds.length ? inArray(column, competitionIds) : sql`false`;
    const competitionRows = await tx.select({ id: competitions.id, title: competitions.title,
      category: competitions.category, status: competitions.status, registrationMode: competitions.registrationMode,
      registrationEndAt: competitions.registrationEndAt }).from(competitions).where(scoped(competitions.id)).limit(501);
    // Keep the legacy name-grouped counts without loading names, contact fields,
    // encrypted snapshots, member lists, review comments or other PII into Node.
    const applicationRows = await tx.select({ competitionId: registrations.competitionId,
      applicantKey: sql<string>`dense_rank() over (order by ${users.name})::text`,
      college: sql<string>`coalesce(${users.college}, '-')`, major: sql<string>`coalesce(${users.major}, '-')`,
      grade: sql<string>`coalesce(${users.grade}, '-')`, status: registrations.status,
      submittedAt: registrations.submittedAt }).from(registrations)
      .innerJoin(users, eq(users.id, registrations.applicantUserId)).where(scoped(registrations.competitionId)).limit(10001);
    const noticeRows = await tx.select({ id: competitionNotices.id, title: competitionNotices.title,
      competitionId: competitionNotices.competitionId, competition: competitions.title,
      status: competitionNotices.status, publishedAt: competitionNotices.publishedAt }).from(competitionNotices)
      .leftJoin(competitions, eq(competitions.id, competitionNotices.competitionId))
      .where(scoped(competitionNotices.competitionId)).limit(1001);
    const eventScope = competitionIds === null ? undefined : competitionIds.length ? or(
      and(eq(eventLogs.targetType, "competition"), inArray(eventLogs.targetId, competitionIds)),
      and(eq(eventLogs.targetType, "notice"), sql`${eventLogs.targetId} in
        (select ${competitionNotices.id}::text from ${competitionNotices} where ${inArray(competitionNotices.competitionId, competitionIds)})`),
    ) : sql`false`;
    const eventRows = await tx.select({ eventType: eventLogs.eventType, targetId: eventLogs.targetId,
      count: count() }).from(eventLogs).where(and(eventScope,
      gte(eventLogs.createdAt, new Date(Date.now() - 90 * 86400000)),
      inArray(eventLogs.eventType, ["view_home", "view_competition_list", "view_competition_detail", "click_register_button",
        "click_competition_register", "submit_registration", "registration_approved", "click_official_link",
        "view_notification", "click_notification_competition"]),
    )).groupBy(eventLogs.eventType, eventLogs.targetId).limit(5001);
    const totalUsers = competitionIds === null ? (await tx.select({ value: count() }).from(users))[0].value : 0;
    if (competitionRows.length > 500 || applicationRows.length > 10000 || noticeRows.length > 1000 || eventRows.length > 5000) {
      throw new Error("Analytics resource limit exceeded");
    }
    return {
      competitions: competitionRows.map(row => ({ ...row, registrationEndAt: row.registrationEndAt?.toISOString() })),
      applications: applicationRows.map(row => ({ ...row, submittedAt: row.submittedAt?.toISOString() })),
      notices: noticeRows.map(row => ({ ...row, publishedAt: row.publishedAt?.toISOString() })),
      eventLogs: eventRows, totalUsers,
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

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
  if (isDemoDataEnabled()) {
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
  if (isDemoDataEnabled()) {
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
  if (isDemoDataEnabled()) {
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
  if (isDemoDataEnabled()) {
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
