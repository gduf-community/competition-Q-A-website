import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client, type PoolClient } from "pg";
import { clubsData } from "../src/lib/data/clubs";
import { validateClubImage } from "../src/server/services/club-content-service";
import { readUploadedFile } from "../src/lib/storage/storage-driver";
import { normalizeRichTextContent } from "../src/lib/storage/rich-text";

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value instanceof Date ? value.toISOString() : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
function hash(value: unknown) { return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex"); }
function immutableHash(row: Record<string, unknown>) {
  const copy = { ...row }; delete copy.status; delete copy.revision; delete copy.updated_at;
  return hash(copy);
}

/** Caller supplies an explicitly selected connection; never load the application's .env. */
export async function migrateClubWorkflow(client: Pick<PoolClient, "query">, options: { mode: "dry-run" | "apply" | "rollback"; batchSize?: number; runId?: string; resume?: string }) {
  const runId = options.runId ?? randomUUID();
  const batchSize = options.batchSize ?? 100;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) throw new Error("batch-size must be 1..1000");
  if (options.mode === "rollback" && !options.runId) throw new Error("rollback requires the original run-id");
  if (![runId, ...(options.resume ? [options.resume] : [])].every(id => /^[a-f0-9-]{36}$/i.test(id))) throw new Error("Invalid run-id/resume UUID");
  const rows = (await client.query("SELECT * FROM club_content ORDER BY id")).rows;
  const issues: Array<{ id: string; reason: string }> = [];
  const privateMediaIssues: Array<{ id: string; reason: string }> = [];
  const assetHashes: Array<{ id: string; kind: string; hash: string }> = [];
  for (const row of rows) {
    if (!clubsData.some(club => club.id === row.club_slug)) issues.push({ id: row.id, reason: "UNKNOWN_CLUB" });
    const mediaIssues = row.status === "published" ? issues : privateMediaIssues;
    let body = row.content;
    if (row.content_storage_key) {
      try { const bytes = await readUploadedFile(row.content_storage_key); body = bytes.toString("utf8"); assetHashes.push({ id: row.id, kind: "body", hash: hash(bytes.toString("base64")) }); }
      catch { mediaIssues.push({ id: row.id, reason: "BODY_ASSET_NOT_FOUND" }); }
    }
    const images = [row.cover_image, ...(row.cover_images_json ?? []), ...[...normalizeRichTextContent(body).html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].map(m => m[1].replace(/&amp;/g, "&"))];
    for (let i = 0; i < images.length; i++) {
      try { const reference = await validateClubImage(images[i], row.club_slug); const bytes = await readUploadedFile(new URL(reference, "https://local.invalid").searchParams.get("key")!); assetHashes.push({ id: row.id, kind: i === 0 ? "cover" : "image", hash: hash(bytes.toString("base64")) }); }
      catch (error) { mediaIssues.push({ id: row.id, reason: (error as { code?: string }).code ?? "IMAGE_CHECK_FAILED" }); }
    }
  }
  const grants = (await client.query("SELECT user_id,role,scope_type,club_slug,competition_id,expires_at,revoked_at FROM role_assignment ORDER BY user_id,role,club_slug,competition_id")).rows;
  const now = Date.now();
  const activeClubGrants = grants.filter(g => g.role === "club_admin" && g.scope_type === "club" && !g.revoked_at && (!g.expires_at || new Date(g.expires_at).getTime() > now) && clubsData.some(c => c.id === g.club_slug)).map(g => [g.user_id, g.club_slug]);
  const report = { runId, mode: options.mode, snapshotAt: new Date().toISOString(), total: rows.length, byStatus: Object.fromEntries([...new Set(rows.map(r => r.status))].map(status => [status, rows.filter(r => r.status === status).length])), immutableHash: hash(rows.map(r => [r.id, immutableHash(r)])), assetHash: hash(assetHashes), grantHash: hash(activeClubGrants), activeClubGrants: activeClubGrants.length, invalidClubGrants: grants.filter(g => g.scope_type === "club" && !clubsData.some(c => c.id === g.club_slug)).length, duplicateClubGrants: activeClubGrants.length - new Set(activeClubGrants.map(g => JSON.stringify(g))).size, expiredGrants: grants.filter(g => g.expires_at && new Date(g.expires_at).getTime() <= now).length, revokedGrants: grants.filter(g => g.revoked_at).length, auditCount: Number((await client.query("SELECT count(*) AS n FROM club_content_logs")).rows[0].n), issues, privateMediaIssues, changed: [] as string[], conflicts: [] as string[] };
  if (options.mode === "dry-run") return report;
  // A missing/invalid published cover blocks activation. Never auto-publish, default-image or offline.
  if (options.mode === "apply" && issues.length) throw new Error("Migration blocked by unresolved club/cover inventory; run dry-run and remediate explicitly.");
  const candidates = options.mode === "rollback"
    ? (await client.query("SELECT * FROM club_workflow_migration WHERE run_id=$1 AND rolled_back_at IS NULL ORDER BY content_id", [runId])).rows
    : rows.filter(r => ["pending_review", "rejected"].includes(r.status) && (!options.resume || r.id > options.resume));
  for (let offset = 0; offset < candidates.length; offset += batchSize) {
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL lock_timeout='5s'");
      await client.query("SELECT pg_advisory_xact_lock(706974)");
      for (const before of candidates.slice(offset, offset + batchSize)) {
        const contentId = options.mode === "rollback" ? before.content_id : before.id;
        const current = (await client.query("SELECT * FROM club_content WHERE id=$1 FOR UPDATE", [contentId])).rows[0];
        if (!current) { report.conflicts.push(contentId); continue; }
        if (options.mode === "rollback") {
          if (current.status !== "draft" || current.revision !== before.new_revision || hash(current) !== before.after_hash) { report.conflicts.push(contentId); continue; }
          await client.query("UPDATE club_content SET status=$2,revision=revision+1,updated_at=now() WHERE id=$1 AND revision=$3", [contentId, before.old_status, before.new_revision]);
          await client.query("UPDATE club_workflow_migration SET rolled_back_at=now() WHERE content_id=$1", [contentId]);
          await client.query("INSERT INTO club_content_logs(content_id,action,old_status,new_status,old_revision,new_revision,description) VALUES ($1,'workflow_rollback','draft',$2,$3,$4,$5)", [contentId, before.old_status, current.revision, current.revision + 1, `run=${runId}`]);
        } else {
          if (current.revision !== before.revision || current.status !== before.status || hash(current) !== hash(before)) { report.conflicts.push(contentId); continue; }
          const existing = (await client.query("SELECT rolled_back_at FROM club_workflow_migration WHERE content_id=$1", [contentId])).rows[0];
          if (existing) { report.conflicts.push(contentId); continue; }
          const after = (await client.query("UPDATE club_content SET status='draft',revision=revision+1,updated_at=now() WHERE id=$1 AND revision=$2 AND status=$3 RETURNING *", [contentId, before.revision, before.status])).rows[0];
          if (!after || immutableHash(after) !== immutableHash(before)) throw new Error("Migration invariant failed");
          await client.query("INSERT INTO club_workflow_migration(content_id,run_id,old_status,old_revision,new_revision,before_hash,after_hash,immutable_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [contentId, runId, before.status, before.revision, after.revision, hash(before), hash(after), immutableHash(before)]);
          await client.query("INSERT INTO club_content_logs(content_id,action,old_status,new_status,old_revision,new_revision,description) VALUES ($1,'workflow_migrate',$2,'draft',$3,$4,$5)", [contentId, before.status, before.revision, after.revision, `run=${runId}`]);
        }
        report.changed.push(contentId);
      }
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  }
  const afterRows = (await client.query("SELECT * FROM club_content ORDER BY id")).rows;
  if (afterRows.length !== rows.length || hash(afterRows.map(r => [r.id, immutableHash(r)])) !== report.immutableHash) throw new Error("Post-migration count/content/ownership invariant failed");
  return report;
}

async function main() {
  const args = process.argv.slice(2);
  const known = new Set(["--apply", "--rollback", "--dry-run", "--batch-size", "--run-id", "--resume", "--report"]);
  for (let i = 0; i < args.length; i++) { if (!known.has(args[i])) throw new Error(`Unknown option: ${args[i]}`); if (["--batch-size", "--run-id", "--resume", "--report"].includes(args[i])) { if (!args[++i] || args[i].startsWith("--")) throw new Error("Missing option value"); } }
  if (args.filter(a => ["--apply", "--rollback", "--dry-run"].includes(a)).length > 1) throw new Error("Choose one mode");
  const value = (flag: string) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
  const raw = process.env.CLUB_MIGRATION_DATABASE_URL;
  if (!raw) throw new Error("Explicit CLUB_MIGRATION_DATABASE_URL required; application .env is never loaded.");
  const url = new URL(raw);
  if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error("Invalid database URL");
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && /_test$/.test(url.pathname);
  if (!local && process.env.CLUB_MIGRATION_ALLOW_REMOTE !== "true") throw new Error("Remote inventory/write requires explicit CLUB_MIGRATION_ALLOW_REMOTE=true and the release window's authorization.");
  const reportPath = value("--report");
  if (reportPath) await writeFile(reportPath, JSON.stringify({ status: "started" }), { flag: "wx", mode: 0o600 });
  const client = new Client({ connectionString: raw }); await client.connect();
  try {
    const report = await migrateClubWorkflow(client, { mode: args.includes("--apply") ? "apply" : args.includes("--rollback") ? "rollback" : "dry-run", batchSize: value("--batch-size") ? Number(value("--batch-size")) : undefined, runId: value("--run-id"), resume: value("--resume") });
    if (reportPath) await writeFile(reportPath, JSON.stringify(report, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ runId: report.runId, mode: report.mode, total: report.total, changed: report.changed.length, conflicts: report.conflicts.length, blockingIssues: report.issues.length }));
    if (report.issues.length || report.conflicts.length) process.exitCode = 2;
  } finally { await client.end(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main().catch(error => { console.error(error.message); process.exitCode = 1; });
