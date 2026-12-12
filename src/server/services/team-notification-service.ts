import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { teamNotificationOutbox as outbox, teamNotifications as inbox } from "@/lib/db/schema";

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
    id: inbox.id, teamId: inbox.teamId, applicationId: inbox.applicationId, eventType: inbox.eventType,
    payload: inbox.payload, createdAt: inbox.createdAt, readAt: inbox.readAt,
  }).from(inbox).where(eq(inbox.userId, userId)).orderBy(desc(inbox.createdAt), desc(inbox.id)).limit(50);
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
