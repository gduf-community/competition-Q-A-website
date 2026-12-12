import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import { competitionRegistrationPublications, competitionRegistrationWindows, competitions } from "@/lib/db/schema";

export class RegistrationHistoryConflictError extends Error {}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type RegistrationHistoryEdit = {
  reopen?: { commandId: string; reason: string };
  publicationCorrection?: { occurredAt: string; reason: string; evidence: string; supersedesId?: string };
};

// Caller holds the competition row lock. Publication is emitted only by a
// successful server status transition, never by a browser success signal.
export async function recordCompetitionRegistrationHistory(tx: Transaction, input: {
  competition: Pick<typeof competitions.$inferSelect, "id" | "registrationStartAt" | "registrationEndAt">;
  operatorUserId?: string;
  reason: string;
  isNew?: boolean;
  becamePublic?: boolean;
  newEpisode?: boolean;
  edit?: RegistrationHistoryEdit;
  now?: Date;
}) {
  const { competition, edit } = input;
  const now = input.now ?? new Date();
  const [current] = await tx.select().from(competitionRegistrationWindows)
    .where(and(eq(competitionRegistrationWindows.competitionId, competition.id), isNull(competitionRegistrationWindows.effectiveTo)));
  const reopen = edit?.reopen;
  if ((reopen || edit?.publicationCorrection) && !input.operatorUserId) {
    throw new RegistrationHistoryConflictError("补录或重开必须有可追溯的操作人。");
  }
  const [replayed] = reopen ? await tx.select().from(competitionRegistrationWindows)
    .where(eq(competitionRegistrationWindows.commandId, reopen.commandId)) : [];
  if (replayed && (replayed.competitionId !== competition.id || replayed.id !== current?.id || replayed.reason !== reopen?.reason ||
      replayed.startAt?.getTime() !== competition.registrationStartAt?.getTime() ||
      replayed.endAt?.getTime() !== competition.registrationEndAt?.getTime())) {
    throw new RegistrationHistoryConflictError("重开命令与原窗口不一致，请使用新的命令编号。");
  }
  const datesChanged = !current || current.startAt?.getTime() !== competition.registrationStartAt?.getTime() ||
    current.endAt?.getTime() !== competition.registrationEndAt?.getTime();
  const newEpisode = input.newEpisode || (reopen && !replayed);
  if (newEpisode && (!competition.registrationStartAt || !competition.registrationEndAt ||
      (current?.endAt && competition.registrationStartAt <= current.endAt))) {
    throw new RegistrationHistoryConflictError("新报名周期必须在原截止时间后开始，并提供完整的起止时间。");
  }
  if (reopen && !reopen.reason.trim()) throw new RegistrationHistoryConflictError("重开报名必须填写原因。");
  if (datesChanged || newEpisode) {
    if (current) await tx.update(competitionRegistrationWindows).set({ effectiveTo: now })
      .where(eq(competitionRegistrationWindows.id, current.id));
    await tx.insert(competitionRegistrationWindows).values({
      competitionId: competition.id,
      episodeId: newEpisode || !current ? randomUUID() : current.episodeId,
      windowVersion: newEpisode || !current ? 1 : current.windowVersion + 1,
      startAt: competition.registrationStartAt, endAt: competition.registrationEndAt,
      effectiveFrom: now, source: input.isNew || current ? "live" : "observed-current",
      operatorUserId: input.operatorUserId ?? null, reason: reopen?.reason ?? input.reason,
      commandId: reopen?.commandId ?? null,
    });
  }
  if (input.becamePublic) {
    const [existing] = await tx.select({ id: competitionRegistrationPublications.id }).from(competitionRegistrationPublications)
      .where(eq(competitionRegistrationPublications.competitionId, competition.id)).limit(1);
    if (!existing) await tx.insert(competitionRegistrationPublications).values({
      competitionId: competition.id, occurredAt: now, source: "status-transition", confidence: "confirmed",
      operatorUserId: input.operatorUserId ?? null, reason: input.reason,
    });
  }
  const correction = edit?.publicationCorrection;
  if (correction) {
    const occurredAt = new Date(correction.occurredAt);
    if (!Number.isFinite(occurredAt.getTime()) || occurredAt > now || !correction.reason.trim() || !correction.evidence.trim()) {
      throw new RegistrationHistoryConflictError("公开时间补录必须提供非未来时间、原因及可复核证据。");
    }
    const publication = await getCurrentPublication(competition.id, tx);
    if (correction.supersedesId) {
      if (publication?.id !== correction.supersedesId) {
        throw new RegistrationHistoryConflictError("原公开事实已更正或不属于当前比赛，请刷新后重试。");
      }
    } else if (publication) {
      throw new RegistrationHistoryConflictError("已有公开事实；更正时必须明确指定原事实编号。");
    }
    await tx.insert(competitionRegistrationPublications).values({
      competitionId: competition.id, occurredAt, source: "admin-attested", confidence: "attested",
      operatorUserId: input.operatorUserId ?? null, reason: correction.reason.trim(), evidence: correction.evidence.trim(),
      supersedesId: correction.supersedesId ?? null,
    });
  }
}

export async function getCurrentPublication(competitionId: string, db: Pick<Database, "select"> = getDb()) {
  const p = competitionRegistrationPublications;
  const [publication] = await db.select({ id: p.id, occurredAt: p.occurredAt, source: p.source }).from(p)
    .where(and(eq(p.competitionId, competitionId),
      sql`not exists (select 1 from competition_registration_publication later where later.supersedes_id = ${p.id})`)).limit(1);
  return publication ?? null;
}
