import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { cpus, totalmem } from "node:os";
import type { TestContext } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type QueryConfig } from "pg";
import { participationLimits as limits } from "@/lib/admin/participation-metrics";
import { parseParticipationQuery, type ParticipationQuery } from "@/lib/admin/participation-query";
import type { SessionUser } from "@/lib/auth/session";
import * as schema from "@/lib/db/schema";
import { getParticipationDistributions } from "@/server/repositories/participation-distribution";
import { getParticipants } from "@/server/repositories/participation-people-repository";
import { getParticipationCompetitions, participationSnapshot, type ParticipationTx } from "@/server/repositories/participation-repository";
import { getParticipationTrend } from "@/server/repositories/participation-trend";
import { participationAccess } from "@/server/services/participation-service";

export async function seed(pool: Pool, id: string, size: number, sharedFrom?: string, overlap = 0) {
  await pool.query(`WITH students AS (
    INSERT INTO "user"(id,name,email,email_verified,analytics_student_kind,grade,major)
    SELECT gen_random_uuid(),'fixture',gen_random_uuid()||'@example.invalid',now(),'student',
      (2021+i%4)::text,'group-'||(i%11) FROM generate_series(1,$2::int) i RETURNING id,grade,major
  ), grants AS (
    INSERT INTO role_assignment(user_id,role,scope_type) SELECT id,'student_user','global' FROM students
  ), entrants AS (
    SELECT id,grade,major FROM students
    UNION ALL
    (SELECT u.id,u.grade,u.major FROM "user" u JOIN registration r ON r.applicant_user_id=u.id
      WHERE r.competition_id=$3::uuid ORDER BY u.id LIMIT $4)
  ), entries AS (
    INSERT INTO registration(registration_no,competition_id,applicant_user_id,apply_mode,status,revision_no,
      form_version_id,submitted_at,applicant_snapshot_json)
    SELECT replace(gen_random_uuid()::text,'-',''),f.competition_id,s.id,'team','submitted',1,v.id,
      '2025-04-02T00:00Z'::timestamptz+interval '1 minute'*(row_number() OVER ()%4000),
      jsonb_build_object('userId',s.id,'accountKind','student','grade',s.grade,'major',s.major)
    FROM entrants s CROSS JOIN registration_form f JOIN registration_form_version v ON v.form_id=f.id
    WHERE f.competition_id=$1 RETURNING *
  ), revisions AS (
    INSERT INTO registration_revision(registration_id,revision_no,action_type,applicant_snapshot_json,
      team_snapshot_json,form_version_id,created_by,created_at)
    SELECT id,1,'submit',applicant_snapshot_json,'[]',form_version_id,applicant_user_id,submitted_at FROM entries
  )
  INSERT INTO registration_audit_log(registration_id,revision_no,from_status,to_status,action,operator_role,comment,created_at)
  SELECT id,1,'submitted','submitted','submit','student_user','fixture',submitted_at FROM entries`, [id, size, sharedFrom ?? null, overlap]);
}

const views = {
  overview: async (tx: ParticipationTx, id: string, q: ParticipationQuery, at: string) =>
    ({ competition: (await getParticipationCompetitions(tx, [id], q, at))[0] }),
  trend: getParticipationTrend,
  distribution: async (tx: ParticipationTx, id: string, q: ParticipationQuery, at: string) =>
    (await getParticipationDistributions(tx, [id], q, at)).get(id)!,
  participants: (tx: ParticipationTx, id: string, q: ParticipationQuery, at: string) => getParticipants(tx, id, q, at, {}),
};
type View = keyof typeof views;

// Reproduce the former snapshot checks and repeated event join on exactly the same data and bindings.
// Both branches still run through the normal repository and result mappers.
function previousQuery(text: string) {
  return text.replace(`SELECT id FROM regs WHERE status<>'draft' EXCEPT SELECT registration_id FROM parts) OR EXISTS (
        SELECT v.id FROM registration_revision v JOIN regs r ON r.id=v.registration_id
          WHERE v.action_type IN ('submit','resubmit') EXCEPT SELECT revision_id FROM parts`, `SELECT 1 FROM regs r WHERE r.status<>'draft' AND NOT EXISTS (
        SELECT 1 FROM parts p WHERE p.registration_id=r.id)) OR EXISTS (
        SELECT 1 FROM registration_revision v JOIN regs r ON r.id=v.registration_id
          WHERE v.action_type IN ('submit','resubmit') AND NOT EXISTS (SELECT 1 FROM parts p WHERE p.revision_id=v.id)`)
    .replace(`l.to_status,l.from_status,
        r.status AS current_status,r.revision_no AS current_revision,`, `l.to_status,l.from_status,`)
    .replace(`FROM events e
        WHERE e.revision_no`, `FROM events e JOIN records r ON r.id=e.registration_id
        WHERE e.revision_no`)
    .replace(`e.to_status<>e.current_status OR e.revision_no<>e.current_revision`, `e.to_status<>r.status OR e.revision_no<>r.revision_no`);
}

export function quantiles(values: number[]) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a,b) => a-b);
  const at = (p: number) => Number(sorted[Math.ceil(sorted.length*p)-1].toFixed(3));
  return { p50: at(.5), p95: at(.95), p99: at(.99) };
}

// Exclude conditions, constants, parameter values and query text from diagnostics.
export function planStats(root: Record<string, unknown>) {
  let scanned = 0, cteRows = 0;
  const tree: object[] = [];
  function visit(node: Record<string, unknown>, depth: number) {
    const loops = Number(node["Actual Loops"]);
    const rows = Number(node["Actual Rows"]);
    if (node["Node Type"] === "CTE Scan") cteRows += rows*loops;
    if (node["Relation Name"]) scanned += (rows+Number(node["Rows Removed by Filter"] ?? 0)
      +Number(node["Rows Removed by Index Recheck"] ?? 0))*loops;
    tree.push({ depth, op: node["Node Type"], relation: node["Relation Name"], index: node["Index Name"],
      rows, loops, hit: node["Shared Hit Blocks"], read: node["Shared Read Blocks"], ms: node["Actual Total Time"] });
    for (const child of (node.Plans ?? []) as Record<string,unknown>[]) visit(child, depth+1);
  }
  visit(root,0);
  return { scanned, cteRows, hit: root["Shared Hit Blocks"], read: root["Shared Read Blocks"],
    tree: process.env.TEST_PARTICIPATION_PLANS === "1" ? tree : undefined };
}

export async function benchmarkParticipation(t: TestContext, target: URL, ids: string[]) {
  const size = Number(process.env.TEST_PARTICIPATION_SIZE ?? 256);
  const runs = Number(process.env.TEST_PARTICIPATION_RUNS ?? 20);
  assert.ok(Number.isSafeInteger(size) && size>=100 && size<=5000);
  assert.ok(Number.isSafeInteger(runs) && runs>=3 && runs<=100);
  assert.ok(/^\/participation_[a-f0-9]{32}_test$/.test(target.pathname));
  const pool = new Pool({ connectionString: target.toString(), max: 2, connectionTimeoutMillis: 3000 });
  const report = (data: object) => t.diagnostic(JSON.stringify({ evidence: "participation-p0", ...data }));
  const actor = (id: string): SessionUser => ({ id, name: "fixture", source: "authjs", role: "competition_admin",
    roles: ["competition_admin"], scopedCompetitionIds: [id], scopedClubSlugs: [],
    registrationGrants: [{ id, role: "competition_admin", scopeType: "competition", competitionId: id,
      clubSlug: null, expiresAt: null, revokedAt: null }] });
  const reference = new Map<string,string>();
  const tokens = new Map<string,string>();
  const sizes = [size, Math.floor(size/4)];
  let fixed = "";
  try {
    for (const [i,id] of ids.entries()) await seed(pool,id,sizes[i]);
    await pool.query("ANALYZE");
    report({ node: process.version, pg: (await pool.query("SHOW server_version")).rows[0].server_version,
      cpu: cpus()[0]?.model, cores: cpus().length, ram: totalmem(), sizes, runs, pool: 2, cache: false });
    for (const phase of ["baseline","setDifference"]) {
      const sample = async (view: View, scope: number, profile = false) => {
        const id = ids[scope];
        const viewer = actor(id);
        participationAccess(viewer,[id],view);
        const q = parseParticipationQuery(new URLSearchParams("countingBasis=ever-submitted"),view);
        const start = performance.now();
        const client = await pool.connect();
        const wait = performance.now()-start;
        try {
          const statements: { text: string; values: unknown[] }[] = [];
          let replacements = 0;
          const db = drizzle(new Proxy(client, { get(target, key) {
            if (key !== "query") return Reflect.get(target,key);
            return (config: QueryConfig, values: unknown[]) => {
              const text = phase === "baseline" ? previousQuery(config.text) : config.text;
              if (text !== config.text) replacements++;
              if (/^\s*(WITH|SELECT)\b/i.test(text)) statements.push({ text,values });
              return target.query({ ...config, text },values);
            };
          } }), { schema });
          const { data, metadata, recalculateMs } = await db.transaction(async tx => {
            await tx.execute(sql`SET LOCAL statement_timeout = '2s'`);
            await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
            const { metadata } = await participationSnapshot(tx,[id],q,id);
            fixed ||= metadata.asOf;
            const recalculate = performance.now();
            const data = await views[view](tx, id, q, fixed);
            return { data, metadata, recalculateMs: performance.now() - recalculate };
          }, { isolationLevel: "repeatable read", accessMode: "read only" });
          const bytes = Buffer.byteLength(JSON.stringify({ ...metadata, ...data }));
          const ms = performance.now()-start;
          if (phase === "baseline") assert.equal(replacements, view === "trend" ? 2 : 1, "baseline SQL drifted");
          assert.ok(bytes<=limits.maxResponseBytes);
          assert.equal(metadata.snapshotToken,tokens.get(id) ?? metadata.snapshotToken);
          tokens.set(id,metadata.snapshotToken);
          assert.equal(metadata.dataStatus,"complete");
          const n = "competition" in data ? data.competition.counts.participantCount :
            "daily" in data ? data.daily.at(-1)?.cumulative : "joint" in data ? data.joint.reduce((s,g) => s+g.count,0) : data.total;
          assert.equal(n,sizes[scope]);
          const key = view+scope;
          const digest = createHash("sha256").update(JSON.stringify([data,metadata.metricVersion,
            metadata.statusScope,metadata.coverage,metadata.cohort])).digest("hex");
          assert.equal(digest,reference.get(key) ?? digest,"result changed on frozen facts");
          reference.set(key,digest);
          assert.equal(statements.length, view === "trend" ? 3 : 2, "P0 data SQL count");
          if (profile) {
            const plans = [];
            await client.query("BEGIN READ ONLY");
            await client.query("SET LOCAL statement_timeout = '2s'");
            for (const statement of statements) {
              const result = await client.query("EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) "+statement.text,statement.values);
              const plan = result.rows[0]["QUERY PLAN"][0];
              plans.push({ ms: plan["Execution Time"], ...planStats(plan.Plan) });
            }
            await client.query("COMMIT");
            report({ phase,view,firstMs: Number(ms.toFixed(3)),sqlCount: statements.length,bytes,metricVersion: metadata.metricVersion,
              coverage: metadata.coverage,freshnessMs: Date.parse(metadata.asOf)-Date.parse(metadata.dataThrough!),plans });
          }
          return { ms, wait, recalculateMs };
        } catch (error) {
          if (profile) await client.query("ROLLBACK");
          if (error instanceof Error && "cause" in error) {
            const code = (error.cause as { code?: string })?.code;
            throw new Error("Database benchmark query failed", { cause: code });
          }
          throw error;
        } finally { client.release(); }
      };
      for (const view of Object.keys(views) as View[]) {
        await sample(view,0,true);
        const before = process.cpuUsage();
        const warm = [];
        let failures = 0;
        for (let i=0; i<runs; i++) {
          try { warm.push(await sample(view,0)); }
          catch (error) { failures++; if (!(error instanceof Error && "cause" in error)) throw error; }
        }
        const cpu = process.cpuUsage(before);
        report({ phase,view,failures,failureRate: failures/runs,latencyMs: quantiles(warm.map(x => x.ms)),
          recalculateMs: quantiles(warm.map(x => x.recalculateMs)),
          waitMs: quantiles(warm.map(x => x.wait)), nodeCpuMs: (cpu.user+cpu.system)/1000,
          processPeakRssKiB: process.resourceUsage().maxRSS });
        assert.equal(failures,0);
        const mixed = await Promise.all([0,1,1,0].map(scope => sample(view,scope)));
        report({ phase,view,concurrency: mixed.length,mixedMs: quantiles(mixed.map(x => x.ms)),
          poolWaitMs: quantiles(mixed.map(x => x.wait)) });
        assert.throws(() => participationAccess(actor(ids[0]),[ids[1]],view));
        assert.throws(() => participationAccess({ ...actor(ids[0]), scopedCompetitionIds: [], registrationGrants: [] },[ids[0]],view));
      }
    }
    // The lock exists solely in the disposable test database.
    const blocker = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("LOCK TABLE registration IN ACCESS EXCLUSIVE MODE");
      await assert.rejects(drizzle(pool, { schema }).transaction(async tx => {
        await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
        await participationSnapshot(tx,[ids[0]],parseParticipationQuery(new URLSearchParams(),"overview"),randomUUID());
      }), (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "55P03");
      report({ expectedLockTimeout: true, equalResults: true, cache: false });
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
  } finally { await pool.end(); }
}
