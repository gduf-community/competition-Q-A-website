import { and, asc, count, desc, eq, gte, inArray, lte, or, sql, type SQL } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { activeCompetitionStatuses } from "@/lib/competition-status";
import { getAppTimeZone } from "@/lib/date-time";
import { apiErrorLogs, competitionNotices, competitions, eventLogs, registrations, users } from "@/lib/db/schema";

/** Dashboard counts do not need business DTOs, rich text or decrypted emails. */
export async function getAdminDashboardData(competitionIds: string[] | null) {
  const now = new Date();
  const weekMs = 7 * 86400000;
  return getDb().transaction(async tx => {
    const scope = (column: typeof competitions.id | typeof registrations.competitionId | typeof competitionNotices.competitionId) =>
      competitionIds === null ? undefined : competitionIds.length ? inArray(column, competitionIds) : sql`false`;
    const [competitionStats] = await tx.select({ total: count(),
      active: sql<number>`count(*) filter (where ${inArray(competitions.status, [...activeCompetitionStatuses])})::int`,
    }).from(competitions).where(scope(competitions.id));
    // Preserve the old dashboard's minute-precision display-time interpretation.
    const submitted = sql`date_trunc('minute', ${registrations.submittedAt} at time zone ${getAppTimeZone()}) at time zone ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
    const applicationStats = await tx.select({ status: registrations.status, total: count(),
      recent: sql<number>`count(*) filter (where ${submitted} between ${new Date(now.getTime() - weekMs)} and ${now})::int`,
    }).from(registrations).innerJoin(users, eq(users.id, registrations.applicantUserId))
      .innerJoin(competitions, eq(competitions.id, registrations.competitionId))
      .where(scope(registrations.competitionId)).groupBy(registrations.status);
    const [applicants] = await tx.select({ total: sql<number>`count(distinct ${users.name})::int` })
      .from(registrations).innerJoin(users, eq(users.id, registrations.applicantUserId))
      .innerJoin(competitions, eq(competitions.id, registrations.competitionId)).where(scope(registrations.competitionId));
    const trends = await tx.select({ bucket: sql<number>`floor(extract(epoch from (${now}::timestamptz - ${submitted})) / 604800)::int`, total: count() })
      .from(registrations).innerJoin(users, eq(users.id, registrations.applicantUserId))
      .innerJoin(competitions, eq(competitions.id, registrations.competitionId))
      .where(and(scope(registrations.competitionId), sql`${submitted} <= ${now} and ${submitted} > ${new Date(now.getTime() - 4 * weekMs)}`))
      .groupBy(sql`1`);
    const [noticeStats] = await tx.select({ total: count() }).from(competitionNotices).where(scope(competitionNotices.competitionId));
    const userCount = competitionIds === null ? (await tx.select({ total: count() }).from(users))[0].total : applicants.total;
    const statuses = ["draft", "submitted", "approved", "rejected", "withdrawn", "cancelled"] as const;
    const counts = new Map(applicationStats.map(row => [row.status, row.total]));
    const approved = counts.get("approved") ?? 0;
    const closed = approved + (counts.get("rejected") ?? 0);
    return {
      stats: { competitions: competitionStats.total, activeCompetitions: competitionStats.active,
        applications: applicationStats.reduce((sum, row) => sum + row.total, 0), notices: noticeStats.total,
        users: userCount, pendingReviews: counts.get("submitted") ?? 0,
        thisWeekSubmissions: applicationStats.reduce((sum, row) => sum + row.recent, 0),
        approvalRate: closed ? Math.round(approved / closed * 100) : 0 },
      reviewTrend: ["W-3", "W-2", "W-1", "W0"].map((week, index) => ({ week, total: trends.find(row => row.bucket === 3 - index)?.total ?? 0 })),
      statusDistribution: statuses.map(status => ({ status, total: counts.get(status) ?? 0 })),
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

/** Scoped aggregates for the existing DTO; no registration rows or PII enter Node. */
export async function getAdminAnalyticsData(competitionIds: string[] | null) {
  return getDb().transaction(async tx => {
    await tx.execute(sql`SET LOCAL statement_timeout = '2s'`);
    await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
    const scoped = <T extends typeof competitions.id | typeof registrations.competitionId | typeof competitionNotices.competitionId>(column: T) =>
      competitionIds === null ? undefined : competitionIds.length ? inArray(column, competitionIds) : sql`false`;
    const competitionRows = await tx.select({ id: competitions.id, title: competitions.title,
      category: competitions.category, status: competitions.status, registrationMode: competitions.registrationMode,
      registrationEndAt: competitions.registrationEndAt }).from(competitions).where(scoped(competitions.id)).limit(501);
    const applicationRows = await tx.select({ competitionId: registrations.competitionId,
      status: registrations.status, total: count() }).from(registrations)
      .innerJoin(users, eq(users.id, registrations.applicantUserId)).where(scoped(registrations.competitionId))
      .groupBy(registrations.competitionId, registrations.status);
    const [applicationTotals] = await tx.select({ total: count(),
      approved: sql<number>`count(*) filter (where ${registrations.status} = 'approved')::int`,
      closed: sql<number>`count(*) filter (where ${registrations.status} in ('approved','rejected'))::int`,
      pending: sql<number>`count(*) filter (where ${registrations.status} = 'submitted')::int`,
      activeApplicants: sql<number>`count(distinct ${users.name})::int`,
      thisWeek: sql<number>`count(*) filter (where ${registrations.submittedAt} >= ${new Date(Date.now() - 7 * 86400000)})::int`,
    }).from(registrations).innerJoin(users, eq(users.id, registrations.applicantUserId)).where(scoped(registrations.competitionId));
    const dimension = async (column: typeof users.college | typeof users.major | typeof users.grade, limit?: number) => {
      const query = tx.select({ label: sql<string>`coalesce(${column}, '-')`, value: count() }).from(registrations)
        .innerJoin(users, eq(users.id, registrations.applicantUserId)).where(scoped(registrations.competitionId))
        .groupBy(sql`1`).orderBy(desc(count()), sql`1`).$dynamic();
      return limit ? query.limit(limit) : query;
    };
    const byCollege = await dimension(users.college, 8), byMajor = await dimension(users.major, 8), byGrade = await dimension(users.grade);
    const monthlyApplications = await tx.select({ month: sql<string>`to_char(${registrations.submittedAt} at time zone ${Intl.DateTimeFormat().resolvedOptions().timeZone}, 'YYYY-MM')`, total: count() })
      .from(registrations).innerJoin(users, eq(users.id, registrations.applicantUserId))
      .where(and(scoped(registrations.competitionId), sql`${registrations.submittedAt} is not null`))
      .groupBy(sql`1`).orderBy(desc(sql`1`)).limit(6);
    const noticeCounts = await tx.select({ status: competitionNotices.status, total: count() }).from(competitionNotices)
      .where(scoped(competitionNotices.competitionId)).groupBy(competitionNotices.status);
    const noticeRows = await tx.select({ id: competitionNotices.id, title: competitionNotices.title,
      competitionId: competitionNotices.competitionId, competition: competitions.title,
      status: competitionNotices.status, publishedAt: competitionNotices.publishedAt }).from(competitionNotices)
      .leftJoin(competitions, eq(competitions.id, competitionNotices.competitionId))
      .where(and(scoped(competitionNotices.competitionId), eq(competitionNotices.status, "published")))
      .orderBy(sql`${competitionNotices.publishedAt} desc nulls last`, asc(competitionNotices.id)).limit(8);
    const noticeEffects = noticeRows.length ? await tx.select({ id: competitionNotices.id,
      within24h: sql<number>`count(${registrations.id}) filter (where ${registrations.submittedAt} between ${competitionNotices.publishedAt} and ${competitionNotices.publishedAt} + interval '24 hours')::int`,
      within72h: sql<number>`count(${registrations.id}) filter (where ${registrations.submittedAt} between ${competitionNotices.publishedAt} and ${competitionNotices.publishedAt} + interval '72 hours')::int`,
    }).from(competitionNotices).leftJoin(registrations, eq(registrations.competitionId, competitionNotices.competitionId))
      .where(inArray(competitionNotices.id, noticeRows.map(row => row.id))).groupBy(competitionNotices.id) : [];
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
    if (competitionRows.length > 500 || eventRows.length > 5000) {
      throw new Error("Analytics resource limit exceeded");
    }
    return {
      competitions: competitionRows.map(row => ({ ...row, registrationEndAt: row.registrationEndAt?.toISOString() })),
      applications: applicationRows, applicationTotals, byCollege, byMajor, byGrade,
      monthlyApplications: monthlyApplications.reverse(), noticeCounts, noticeEffects,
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
