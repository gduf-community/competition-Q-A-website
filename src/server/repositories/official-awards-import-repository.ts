import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, gt, inArray, max, ne, notInArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { officialAwardImportBatches as batches, officialAwardImportRows as rows, officialAwardAuditLogs as audits, officialAwards as awards, eventLogs, competitions } from "@/lib/db/schema";
import { authorizeAwardActor, awardMatcher, effectiveOfficialAward, previewAwardResolution } from "./official-awards-repository";
import type { SessionUser } from "@/lib/auth/session";
import { awardBatchPreview, OfficialAwardError, type AwardImportInput } from "@/lib/contracts/official-awards";
import { assertCanManageOfficialAwards, assertOfficialAwardWritesEnabled } from "@/server/permissions/official-awards-permissions";
import { encryptAwardSource } from "@/lib/security/official-awards";

export async function getAwardImportCompetition(batchId: string) {
  const [batch] = await getDb().select({ competitionId: batches.competitionId }).from(batches).where(eq(batches.id, batchId)).limit(1);
  if (!batch) throw new OfficialAwardError("BATCH_NOT_FOUND", 404, "批次不存在。");
  return batch.competitionId;
}
export async function isOfficialAwardSourceReferenced(key: string) {
  return (await getDb().select({ id: batches.id }).from(batches).where(eq(batches.sourceFileKey, key)).limit(1)).length > 0;
}

/** Idempotency, all draft rows and append-only business audit commit atomically. Never writes official_award. */
export async function createOfficialAwardImport(args: { actor: SessionUser; input: AwardImportInput; idempotencyKey: string; sourceSha256: string; requestSha256: string; sourceKey: string; importRows: { rowNo: number; groupKey: string | null; rawCiphertext: string; parsedJson: object }[] }) {
  const { actor, input } = args;
  assertCanManageOfficialAwards(actor, input.competitionId);
  assertOfficialAwardWritesEnabled();
  const id = randomUUID();
  return getDb().transaction(async tx => {
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
      // Lock current authorization through this write, including a revocation while parsing the file.
      await authorizeAwardActor(tx, actor, input.competitionId);
      if (!(await tx.select({ id: competitions.id }).from(competitions).where(eq(competitions.id, input.competitionId)).for("key share")).length) throw new OfficialAwardError("COMPETITION_NOT_FOUND", 404, "比赛不存在。");
      const [created] = await tx.insert(batches).values({
        id, competitionId: input.competitionId, sourceKind: input.sourceKind, sourceLabel: input.sourceLabel,
        sourceFileKey: args.sourceKey, sourceSha256: args.sourceSha256, requestSha256: args.requestSha256,
        rowLayout: input.rowLayout, idempotencyKey: args.idempotencyKey, uploadedBy: actor.id!,
      }).onConflictDoNothing().returning({ id: batches.id });
      if (!created) {
        const [existing] = await tx.select({ id: batches.id, requestSha256: batches.requestSha256 }).from(batches).where(and(eq(batches.competitionId, input.competitionId), eq(batches.uploadedBy, actor.id!), eq(batches.idempotencyKey, args.idempotencyKey)));
        if (!existing || existing.requestSha256 !== args.requestSha256) throw new OfficialAwardError("IDEMPOTENCY_CONFLICT", 409, "幂等键已用于其他内容，请核对原批次。");
        return { batchId: existing.id, created: false };
      }
      await tx.insert(rows).values(args.importRows.map(row => ({
        competitionId: input.competitionId, batchId: id, rowNo: row.rowNo, groupKey: row.groupKey,
        rawCiphertext: row.rawCiphertext, parsedJson: row.parsedJson, rowStatus: "pending",
      })));
      // The immutable batch audit keeps replay options without duplicating raw text/rows or exposing PII.
      const { text: sourceText, rows: sourceRows, ...options } = input;
      void sourceText; void sourceRows;
      await tx.insert(audits).values({ competitionId: input.competitionId, subjectType: "batch", subjectId: id, action: "import.created", actorUserId: actor.id!, beforeVersion: null, afterVersion: 1, requestId: randomUUID(), changesJson: { sourceKind: input.sourceKind, rowCount: args.importRows.length, parseConfigCiphertext: encryptAwardSource(JSON.stringify({ version: 1, options })) } });
      return { batchId: id, created: true };
    });
}

export async function listAwardProgress(actor: SessionUser, ids: string[], draftsFor?: string, page = 1) {
  return getDb().transaction(async tx => {
    await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
    const current = await authorizeAwardActor(tx, actor, ids[0]);
    const grantIds = ids.map(id => assertCanManageOfficialAwards(current, id).id);
    if (draftsFor && !ids.includes(draftsFor)) throw new OfficialAwardError("INVALID_INPUT", 400, "草稿必须属于本页比赛。");
    const events = await tx.select({ id: competitions.id, competitionYear: competitions.competitionYear }).from(competitions).where(inArray(competitions.id, ids));
    const confirmed = await tx.select({ id: awards.competitionId, total: count() }).from(awards)
      .where(and(inArray(awards.competitionId, ids), effectiveOfficialAward)).groupBy(awards.competitionId);
    const recent = await tx.select({ id: batches.competitionId, lastImport: max(batches.createdAt) }).from(batches)
      .where(inArray(batches.competitionId, ids)).groupBy(batches.competitionId);
    const open = inArray(batches.status, ["draft", "partially_confirmed"]);
    const pending = await tx.select({ id: batches.competitionId, total: count() }).from(batches).innerJoin(rows, eq(rows.batchId, batches.id))
      .where(and(inArray(batches.competitionId, ids), open, notInArray(rows.rowStatus, ["ignored", "confirmed"]))).groupBy(batches.competitionId);
    const drafts = draftsFor ? await tx.select({ batchId: batches.id, sourceLabel: batches.sourceLabel, createdAt: batches.createdAt }).from(batches)
      .where(and(eq(batches.competitionId, draftsFor), open)).orderBy(desc(batches.createdAt), desc(batches.id)).offset((page - 1) * 10).limit(11) : [];
    await tx.insert(eventLogs).values({ userId: actor.id!, eventType: "admin.official_awards.progress", targetType: "official_awards",
      sourcePage: "/api/admin/official-awards/competitions", metadataJson: { grantIds: [...new Set(grantIds)], ids, draftsFor, page, requestId: randomUUID() } });
    return {
      items: events.map(event => ({ ...event, confirmed: confirmed.find(item => item.id === event.id)?.total ?? 0,
        pending: pending.find(item => item.id === event.id)?.total ?? 0, lastImport: recent.find(item => item.id === event.id)?.lastImport ?? null })),
      drafts: drafts.slice(0, 10), hasMore: drafts.length > 10,
    };
  }, { isolationLevel: "repeatable read" });
}

export async function previewAwardSource(actor: SessionUser, competitionId: string, sourceSha256: string, total: number, cursor: number) {
  return getDb().transaction(async tx => {
    const current = await authorizeAwardActor(tx, actor, competitionId);
    const grant = assertCanManageOfficialAwards(current, competitionId);
    if (!(await tx.select({ id: competitions.id }).from(competitions).where(eq(competitions.id, competitionId))).length) throw new OfficialAwardError("COMPETITION_NOT_FOUND", 404, "比赛不存在。");
    const matches = await tx.select({ id: batches.id }).from(batches).where(and(eq(batches.competitionId, competitionId), eq(batches.sourceSha256, sourceSha256)))
      .orderBy(asc(batches.createdAt), asc(batches.id)).limit(20);
    await tx.insert(eventLogs).values({ userId: actor.id!, eventType: "admin.official_awards.source_previewed", targetType: "competition", targetId: competitionId,
      sourcePage: "/api/admin/official-awards/imports/preview", metadataJson: { grantId: grant.id, requestId: randomUUID(), total, cursor } });
    return matches.map(b => b.id);
  });
}

export async function getOfficialAwardImportPreview(actor: SessionUser, batchId: string, cursor = 0, limit = 50, withMatches = false) {
  const db = getDb();
  return db.transaction(async tx => {
    const [batch] = await tx.select().from(batches).where(eq(batches.id, batchId)).for("share");
    if (!batch) throw new OfficialAwardError("BATCH_NOT_FOUND", 404, "批次不存在。");
    const current = await authorizeAwardActor(tx, actor, batch.competitionId);
    const grant = assertCanManageOfficialAwards(current, batch.competitionId);
    const statuses = await tx.select({ status: rows.rowStatus, total: count() }).from(rows).where(eq(rows.batchId, batchId)).groupBy(rows.rowStatus);
    const counts: Record<string, number> = { total: 0, pending: 0, suggested: 0, ambiguous: 0, unmatched: 0, ready: 0, confirmed: 0, ignored: 0 };
    for (const row of statuses) { counts[row.status] = row.total; counts.total += row.total; }
    const results = await tx.select().from(rows).where(and(eq(rows.batchId, batchId), gt(rows.rowNo, cursor))).orderBy(asc(rows.rowNo)).limit(limit + 1);
    const page = results.slice(0, limit);
    const match = withMatches && page.some(row => row.rowStatus === "pending") ? await awardMatcher(tx, batch.competitionId) : undefined;
    const duplicateBatchIds = batch.sourceSha256 ? (await tx.select({ id: batches.id }).from(batches).where(and(eq(batches.competitionId, batch.competitionId), eq(batches.sourceSha256, batch.sourceSha256), ne(batches.id, batchId))).orderBy(asc(batches.createdAt), asc(batches.id)).limit(20)).map(b => b.id) : [];
    const preview = awardBatchPreview.parse({
      batchId: batch.id, competitionId: batch.competitionId, version: batch.version, sourceKind: batch.sourceKind, sourceLabel: batch.sourceLabel, rowLayout: batch.rowLayout, status: batch.status,
      counts, rows: page.map(row => {
        const parsed = row.parsedJson as { fields: object; errors: string[]; warnings: string[] };
        return { rowId: row.id, rowNo: row.rowNo, rowStatus: row.rowStatus, version: row.version, groupKey: row.groupKey, fields: parsed.fields, ...previewAwardResolution(row, match), errors: parsed.errors, warnings: parsed.warnings };
      }),
      nextCursor: results.length > limit ? page[page.length - 1].rowNo : null,
      duplicateBatchIds,
    });
    // Named read audit persists before any DTO leaves the transaction. Failure returns no PII.
    await tx.insert(eventLogs).values({ userId: actor.id!, eventType: "admin.official_awards.previewed", targetType: "competition", targetId: batch.competitionId, sourcePage: "/api/admin/official-awards/imports/[batchId]", metadataJson: { grantId: grant.id, batchId, requestId: randomUUID(), rowCount: page.length, cursor, limit } });
    return preview;
  }, { isolationLevel: "repeatable read" });
}
