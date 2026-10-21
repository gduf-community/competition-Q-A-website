import { randomUUID } from "node:crypto";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { officialAwardImportBatches as batches, officialAwardImportRows as rows, officialAwardAuditLogs as audits, users, roleAssignments, eventLogs, competitions } from "@/lib/db/schema";
import type { SessionUser } from "@/lib/auth/session";
import { awardBatchPreview, OfficialAwardError, type AwardImportInput } from "@/lib/contracts/official-awards";
import { assertCanManageOfficialAwards } from "@/server/permissions/official-awards-permissions";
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
  const id = randomUUID();
  return getDb().transaction(async tx => {
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
      // Lock current authorization through this write, including a revocation while parsing the file.
      const [user] = await tx.select({ status: users.status }).from(users).where(eq(users.id, actor.id!)).for("share");
      const grants = await tx.select().from(roleAssignments).where(eq(roleAssignments.userId, actor.id!)).for("share");
      if (!user || user.status !== "active") throw new OfficialAwardError("AWARD_SCOPE_DENIED", 403, "账号不可用。");
      assertCanManageOfficialAwards({ id: actor.id, source: actor.source, registrationGrants: grants }, input.competitionId);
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

export async function getOfficialAwardImportPreview(actor: SessionUser, batchId: string, cursor = 0, limit = 50) {
  const db = getDb();
  return db.transaction(async tx => {
    const [batch] = await tx.select().from(batches).where(eq(batches.id, batchId)).for("share");
    if (!batch) throw new OfficialAwardError("BATCH_NOT_FOUND", 404, "批次不存在。");
    const grant = assertCanManageOfficialAwards(actor, batch.competitionId); // only writers may preview official source
    const allRows = await tx.select({ id: rows.id, rowNo: rows.rowNo, version: rows.version, rowStatus: rows.rowStatus, groupKey: rows.groupKey, parsedJson: rows.parsedJson }).from(rows).where(eq(rows.batchId, batchId)).orderBy(asc(rows.rowNo));
    const counts: Record<string, number> = { total: allRows.length, pending: 0, suggested: 0, ambiguous: 0, unmatched: 0, ready: 0, confirmed: 0, ignored: 0 };
    for (const row of allRows) counts[row.rowStatus] = (counts[row.rowStatus] ?? 0) + 1;
    const page = allRows.filter(r => r.rowNo > cursor).slice(0, limit);
    const duplicateBatchIds = batch.sourceSha256 ? (await tx.select({ id: batches.id }).from(batches).where(and(eq(batches.competitionId, batch.competitionId), eq(batches.sourceSha256, batch.sourceSha256), ne(batches.id, batchId))).orderBy(asc(batches.createdAt), asc(batches.id)).limit(20)).map(b => b.id) : [];
    const preview = awardBatchPreview.parse({
      batchId: batch.id, competitionId: batch.competitionId, version: batch.version, sourceKind: batch.sourceKind, sourceLabel: batch.sourceLabel, rowLayout: batch.rowLayout, status: batch.status,
      counts, rows: page.map(row => {
        const parsed = row.parsedJson as { fields: object; errors: string[]; warnings: string[] };
        return { rowId: row.id, rowNo: row.rowNo, rowStatus: row.rowStatus, version: row.version, groupKey: row.groupKey, fields: parsed.fields, errors: parsed.errors, warnings: parsed.warnings };
      }),
      nextCursor: allRows.some(r => r.rowNo > (page[page.length - 1]?.rowNo ?? cursor)) ? page[page.length - 1]?.rowNo ?? null : null,
      duplicateBatchIds,
    });
    // Named read audit persists before any DTO leaves the transaction. Failure returns no PII.
    await tx.insert(eventLogs).values({ userId: actor.id!, eventType: "admin.official_awards.previewed", targetType: "competition", targetId: batch.competitionId, sourcePage: "/api/admin/official-awards/imports/[batchId]", metadataJson: { grantId: grant.id, batchId, requestId: randomUUID(), rowCount: page.length, cursor, limit } });
    return preview;
  }, { isolationLevel: "repeatable read" });
}
