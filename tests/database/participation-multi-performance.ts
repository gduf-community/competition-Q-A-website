import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { participationLimits as limits } from "@/lib/admin/participation-metrics";
import { parseParticipationQuery, validateCompetitionSelection, type ParticipationQuery } from "@/lib/admin/participation-query";
import * as schema from "@/lib/db/schema";
import { getParticipationComparison } from "@/server/repositories/participation-compare";
import { getParticipationIntersection, getParticipationRelations } from "@/server/repositories/participation-relations";
import { participationSnapshot, type ParticipationTx } from "@/server/repositories/participation-repository";
import { planStats, quantiles, seed } from "./participation-performance";

async function populate(pool: Pool, ids: string[]) {
  const size = Number(process.env.TEST_PARTICIPATION_SIZE ?? 256);
  assert.ok(Number.isSafeInteger(size) && size >= 100 && size <= 1000);
  // First two have identical membership. Later competitions mix disjoint,
  // nested and partially overlapping sets. The last one is empty.
  const sizes = ids.map((_, i) => i === ids.length - 1 ? 0 : i < 3 ? size : Math.floor(size * (1 + i % 4) / 4));
  const shared = sizes.map((n, i) => i < 2 ? n : i === 2 ? Math.floor(n / 2) : Math.floor(n * (i % 3) / 3));
  for (const [i, id] of ids.entries()) {
    const overlap = i ? shared[i] : 0;
    await seed(pool, id, sizes[i] - overlap, ids[0], overlap);
  }
  await pool.query("ANALYZE");
  return { sizes, shared };
}

async function measure<T extends object>(t: TestContext, pool: Pool, ids: string[], sizes: number[],
  view: "compare" | "relations" | "intersection", read: (tx: ParticipationTx, q: ParticipationQuery, at: string) => Promise<T>,
  verify: (data: T) => number, snapshotToken?: string) {
  const runs = Number(process.env.TEST_PARTICIPATION_RUNS ?? 20);
  assert.ok(Number.isSafeInteger(runs) && runs >= 3 && runs <= 100);
  const params = new URLSearchParams("countingBasis=ever-submitted");
  if (view === "intersection") params.set("pageSize", String(limits.maxPageSize));
  if (snapshotToken) params.set("snapshotToken", snapshotToken);
  const q = parseParticipationQuery(params, view);
  const selection = view === "intersection" ? "relations" : view;
  assert.deepEqual(validateCompetitionSelection(ids, selection, ids), ids);
  for (const invalid of [[...ids, randomUUID()], [ids[0], ids[0]]]) {
    assert.throws(() => validateCompetitionSelection(invalid, selection, null));
  }
  assert.throws(() => validateCompetitionSelection(ids, selection, ids.slice(1)));
  let digest = "", token = snapshotToken;
  const actor = ids[0];
  const sample = async (profile: boolean) => {
    const start = performance.now();
    const client = await pool.connect();
    const wait = performance.now() - start;
    try {
      const statements: { text: string; values: unknown[] }[] = [];
      const db = drizzle(client, { schema, logger: { logQuery(text, values) {
        if (/^\s*(WITH|SELECT)\b/i.test(text)) statements.push({ text, values });
      } } });
      const { metadata, data } = await db.transaction(async tx => {
        await tx.execute(sql`SET LOCAL statement_timeout = '2s'`);
        await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
        const { metadata, selected } = await participationSnapshot(tx, ids, q, actor);
        assert.equal(selected, ids.length);
        return { metadata, data: await read(tx, q, metadata.asOf) };
      }, { isolationLevel: "repeatable read", accessMode: "read only" });
      const bytes = Buffer.byteLength(JSON.stringify({ ...metadata, ...data }));
      const ms = performance.now() - start;
      const points = verify(data);
      assert.ok(bytes <= limits.maxResponseBytes);
      assert.ok(view === "compare" ? statements.length >= 2 && statements.length <= 5 : statements.length === 2,
        "batch SQL count includes snapshot");
      const hash = createHash("sha256").update(JSON.stringify(data)).digest("hex");
      digest ||= hash;
      assert.equal(hash, digest);
      token ??= metadata.snapshotToken;
      assert.equal(metadata.snapshotToken, token);
      if (profile) {
        const plans = [];
        await client.query("BEGIN READ ONLY");
        try {
          await client.query("SET LOCAL statement_timeout = '2s'");
          for (const { text, values } of statements) {
            const result = await client.query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + text, values);
            const plan = result.rows[0]["QUERY PLAN"][0];
            plans.push({ ms: plan["Execution Time"], ...planStats(plan.Plan) });
          }
        } finally { await client.query("ROLLBACK"); }
        t.diagnostic(JSON.stringify({ view, metricVersion: metadata.metricVersion, sizes, sqlCount: statements.length,
          coverage: metadata.coverage, points, bytes, firstMs: Number(ms.toFixed(3)), plans }));
      }
      return { ms, wait };
    } finally { client.release(); }
  };
  await sample(true);
  const before = process.cpuUsage();
  const warm = [];
  for (let i = 0; i < runs; i++) warm.push(await sample(false));
  const cpu = process.cpuUsage(before);
  const parallel = await Promise.all(Array.from({ length: 4 }, () => sample(false)));
  t.diagnostic(JSON.stringify({ view, runs, latencyMs: quantiles(warm.map(x => x.ms)), waitMs: quantiles(warm.map(x => x.wait)),
    concurrency: parallel.length, concurrentMs: quantiles(parallel.map(x => x.ms)), nodeCpuMs: (cpu.user + cpu.system) / 1000,
    processPeakRssKiB: process.resourceUsage().maxRSS }));
  return token!;
}

export async function benchmarkComparison(t: TestContext, pool: Pool, ids: string[]) {
  assert.equal(ids.length, limits.maxCompare);
  const { sizes } = await populate(pool, ids);
  await measure(t, pool, ids, sizes, "compare", async (tx, q, at) =>
    ({ competitions: await getParticipationComparison(tx, ids, q, at) }), ({ competitions }) => {
    assert.equal(competitions.length, ids.length);
    assert.equal(new Set(competitions.map(c => c.competitionId)).size, ids.length);
    let points = 0;
    for (const c of competitions) {
      const expected = sizes[ids.indexOf(c.competitionId)];
      assert.equal(c.counts.participantCount, expected);
      assert.equal(c.counts.recordCount, expected);
      assert.equal(c.distribution.joint.reduce((sum, g) => sum + g.count, 0), expected);
      assert.equal(c.lifecycle.at(-1)?.count, expected);
      assert.equal(c.lifecycle.at(-1)?.fraction, expected ? 1 : null);
      points += c.lifecycle.length;
    }
    assert.ok(points <= limits.maxTrendPoints);
    return points;
  });
}

export async function benchmarkRelations(t: TestContext, pool: Pool, ids: string[]) {
  assert.equal(ids.length, limits.maxRelations);
  const { sizes, shared } = await populate(pool, ids);
  const matrixToken = await measure(t, pool, ids, sizes, "relations", (tx, q, at) =>
    getParticipationRelations(tx, ids, q, at), ({ nodes, pairs }) => {
    assert.deepEqual(nodes.map(n => n.competitionId), ids);
    assert.deepEqual(nodes.map(n => n.count), sizes);
    const unique = new Set<string>();
    for (const pair of pairs) {
      const i = ids.indexOf(pair.leftId), j = ids.indexOf(pair.rightId);
      assert.ok(i >= 0 && i <= j);
      unique.add(i + "/" + j);
      const common = i === j ? sizes[i] : Math.min(shared[i], shared[j]);
      const union = sizes[i] + sizes[j] - common;
      assert.equal(pair.intersection, common);
      assert.equal(pair.union, union);
      assert.equal(pair.jaccard, union ? common / union : null);
    }
    assert.equal(unique.size, ids.length * (ids.length + 1) / 2);
    assert.equal(pairs.length, unique.size);
    assert.doesNotMatch(JSON.stringify({ nodes, pairs }), /fixture|@example|participantKey|userId/);
    return pairs.length - ids.length;
  });
  // Keep the entire matrix's snapshot for the separate paged roster read.
  const pair = validateCompetitionSelection([ids[0], ids[2]], "intersection", ids)!;
  assert.throws(() => validateCompetitionSelection(pair, "intersection", [ids[0]]));
  await measure(t, pool, ids, sizes, "intersection", (tx, q, at) =>
    getParticipationIntersection(tx, pair, q, at), data => {
    assert.equal(data.total, shared[2]);
    assert.equal(data.participants.length, Math.min(limits.maxPageSize, shared[2]));
    return data.participants.length;
  }, matrixToken);
}
