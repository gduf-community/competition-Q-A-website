import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { competitionNotices, noticeReadStates } from "@/lib/db/schema";

export async function listReadNoticeIds(userId: string) {
  if (!isDatabaseConfigured()) return [];
  const rows = await getDb()
    .select({ noticeId: noticeReadStates.noticeId })
    .from(noticeReadStates)
    .innerJoin(
      competitionNotices,
      eq(noticeReadStates.noticeId, competitionNotices.id),
    )
    .where(
      and(
        eq(noticeReadStates.userId, userId),
        eq(competitionNotices.status, "published"),
        or(
          isNull(competitionNotices.expiresAt),
          gt(competitionNotices.expiresAt, new Date()),
        ),
      ),
    );
  return rows.map((row) => row.noticeId);
}

export async function markNoticeIdsRead(userId: string, noticeIds: string[]) {
  if (!isDatabaseConfigured() || noticeIds.length === 0) return;
  const db = getDb();
  const validNotices = await db
    .select({ id: competitionNotices.id })
    .from(competitionNotices)
    .where(
      and(
        inArray(competitionNotices.id, noticeIds),
        eq(competitionNotices.status, "published"),
        or(
          isNull(competitionNotices.expiresAt),
          gt(competitionNotices.expiresAt, new Date()),
        ),
      ),
    );
  if (validNotices.length === 0) return;

  await db
    .insert(noticeReadStates)
    .values(
      validNotices.map(({ id: noticeId }) => ({
        userId,
        noticeId,
        readAt: new Date(),
      })),
    )
    .onConflictDoUpdate({
      target: [noticeReadStates.userId, noticeReadStates.noticeId],
      set: { readAt: new Date() },
    });
}
