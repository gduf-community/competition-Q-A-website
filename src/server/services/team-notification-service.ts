import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { competitionTeams, teamJoinApplications as application, teamNotificationOutbox as outbox, teamNotifications as inbox } from "@/lib/db/schema";
import { pendingTeamStatuses } from "@/lib/team-policy";

// Approval is already committed. Retry delivery independently, including after a worker restart.
export async function deliverTeamNotifications(userId?: string) {
  return getDb().transaction(async tx => {
    const events = await tx.select().from(outbox)
      .where(and(isNull(outbox.deliveredAt), userId ? eq(outbox.userId, userId) : undefined))
      .orderBy(asc(outbox.createdAt), asc(outbox.id)).limit(50).for("update", { skipLocked: true });
    if (!events.length) return 0;
    await tx.insert(inbox).values(events.map(({ eventKey, userId, teamId, applicationId, eventType, payload, createdAt }) =>
      ({ eventKey, userId, teamId, applicationId, eventType, payload, createdAt })))
      .onConflictDoNothing({ target: inbox.eventKey });
    await tx.update(outbox).set({ deliveredAt: new Date(), attempts: sql`${outbox.attempts} + 1` })
      .where(inArray(outbox.id, events.map(event => event.id)));
    return events.length;
  });
}

export async function listTeamNotifications(userId: string) {
  await deliverTeamNotifications(userId);
  const rows = await getDb().select({
    id: inbox.id, teamId: inbox.teamId, teamName: competitionTeams.name, applicationId: inbox.applicationId, eventType: inbox.eventType,
    payload: inbox.payload, createdAt: inbox.createdAt, readAt: inbox.readAt,
  }).from(inbox)
    .innerJoin(application, eq(application.id, inbox.applicationId))
    .innerJoin(competitionTeams, eq(competitionTeams.id, application.teamId))
    .where(and(eq(inbox.userId, userId), isNull(inbox.readAt),
      eq(application.status, sql`${inbox.payload}->>'status'`),
      or(
        and(eq(competitionTeams.captainUserId, userId), inArray(application.status, pendingTeamStatuses)),
        and(eq(application.applicantUserId, userId), inArray(application.status, ["approved", "rejected_by_leader", "rejected_by_admin", "expired"]),
          sql`(${application.status} <> 'approved' or exists (select 1 from team_membership m
            where m.origin_application_id = ${application.id} and m.status = 'active'))`,
          sql`not exists (select 1 from team_join_application newer
            where newer.team_id = ${application.teamId} and newer.applicant_user_id = ${application.applicantUserId}
              and newer.attempt_no > ${application.attemptNo})`),
      ),
    )).orderBy(desc(inbox.createdAt), desc(inbox.id)).limit(50);
  return rows.map(({ payload, ...item }) => ({ ...item, status: payload.status, version: payload.version }));
}

export async function markTeamNotificationsRead(userId: string, ids: string[]) {
  if (!ids.length) return;
  await getDb().update(inbox).set({ readAt: new Date() })
    .where(and(eq(inbox.userId, userId), inArray(inbox.id, ids), isNull(inbox.readAt)));
}

const runtime = globalThis as typeof globalThis & { __teamDelivery?: ReturnType<typeof setTimeout> };

export function startTeamNotificationDelivery() {
  if (runtime.__teamDelivery || process.env.TEAM_ENROLLMENT_ENABLED !== "true") return;
  const tick = async () => {
    try { await deliverTeamNotifications(); }
    catch { console.error("[team-notifications] delivery failed; queued events will be retried"); }
    runtime.__teamDelivery = setTimeout(tick, 10_000);
    runtime.__teamDelivery.unref();
  };
  runtime.__teamDelivery = setTimeout(tick, 10_000);
  runtime.__teamDelivery.unref();
}
