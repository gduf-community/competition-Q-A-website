import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import ts from "typescript";
import * as schema from "@/lib/db/schema";
import * as shared from "@/server/repositories/security-situation-shared";
import * as repositoryShared from "@/server/repositories/security-repository-shared";
import * as ipUtils from "@/lib/security/ip-utils";
import { getDb } from "@/lib/db/client";
import type * as policyRepository from "@/server/repositories/security-access-policy-repository";

const rawUrl = process.env.TEST_DATABASE_URL;
if (!rawUrl) throw new Error("Explicit loopback TEST_DATABASE_URL is required.");
const url = new URL(rawUrl);
if (!["postgres:", "postgresql:"].includes(url.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !/^\/[a-z0-9_]+_test$/.test(url.pathname) || url.search) throw new Error("Disposable loopback *_test DB required.");
const name = `policy_lease_${randomUUID().replaceAll("-", "")}_test`;
const setup = new Pool({ connectionString: rawUrl });
url.pathname = "/" + name;
const pool = new Pool({ connectionString: url.toString() });
const require = createRequire(import.meta.url);
let created = false, source = "";
before(async () => {
  await setup.query(`CREATE DATABASE "${name}"`); created = true;
  Object.assign(process.env, { DATABASE_URL: url.toString(), APP_DATA_MODE: "database", PG_SSL: "false" });
  const directory = new URL("../../src/lib/db/migrations/", import.meta.url);
  const client = await pool.connect();
  try {
    for (const file of (await readdir(directory)).filter(file => file.endsWith(".sql")).sort()) {
      await client.query("BEGIN");
      try { await client.query(await readFile(new URL(file, directory), "utf8")); await client.query("COMMIT"); }
      catch (error) { await client.query("ROLLBACK"); throw new Error(file, { cause: error }); }
    }
  } finally { client.release(); }
  await pool.query("INSERT INTO access_policy(name,policy_type,config) VALUES('initial',$1,$2)", [shared.POLICY_TYPE, { allow_provinces: ["广东"], block_unknown_region: true }]);
  source = ts.transpileModule(await readFile(new URL("../../src/server/repositories/security-access-policy-repository.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
});
after(async () => {
  const globals = globalThis as typeof globalThis & { __competitionPool?: Pool; __competitionDb?: unknown };
  await globals.__competitionPool?.end(); delete globals.__competitionPool; delete globals.__competitionDb;
  await pool.end();
  try { if (created) await setup.query(`DROP DATABASE "${name}"`); } finally { await setup.end(); }
});

/** Separate module closures simulate independent API processes against one actual DB. */
function instance(options: { database?: () => ReturnType<typeof getDb>; now?: () => number } = {}) {
  const mod = { exports: {} };
  const dependencies: Record<string, unknown> = {
    "@/lib/db/schema": schema,
    "@/lib/db/config": { isDemoDataEnabled: () => false },
    "@/lib/db/client": { getDb: options.database ?? getDb },
    "./security-situation-shared": shared,
    "./security-repository-shared": repositoryShared,
    "@/lib/security/ip-utils": ipUtils,
  };
  new Function("require", "module", "exports", "performance", source)(
    (name: string) => name in dependencies ? dependencies[name] : require(name), mod, mod.exports,
    { now: options.now ?? (() => performance.now()) },
  );
  return mod.exports as typeof policyRepository;
}

async function waitForWriter(application: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const rows = await pool.query("SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event='PgSleep'", [application]);
    if (rows.rowCount) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error("Writer never reached its read-lease wait.");
}

test("independent instances single-flight cold loads, serve hot policy without SQL, and see committed writes", { timeout: 15_000 }, async () => {
  const a = instance(), b = instance();
  getDb();
  const databasePool = (globalThis as typeof globalThis & { __competitionPool: Pool }).__competitionPool;
  let acquisitions = 0;
  const acquire = () => { acquisitions++; }; databasePool.on("acquire", acquire);
  try {
    const cold = await Promise.all(Array.from({ length: 30 }, () => a.getAccessPolicy()));
    assert.equal(acquisitions, 1); assert.ok(cold.every(policy => policy.name === "initial"));
    assert.ok(cold.every(policy => Number.isSafeInteger(policy.id) && policy.id > 0));
    assert.equal((await b.getAccessPolicy()).name, "initial"); assert.equal(acquisitions, 2);
    assert.equal((await pool.query("SELECT count(*)::int AS total FROM access_policy_cache_lease")).rows[0].total, 2);
    const before = acquisitions;
    await Promise.all(Array.from({ length: 30 }, () => Promise.all([a.getAccessPolicy(), b.getAccessPolicy()])));
    assert.equal(acquisitions, before, "60 hot reads must acquire no DB connection");
    const writer = await pool.connect(), application = "policy-writer-" + randomUUID();
    try {
      await writer.query("SELECT set_config('application_name',$1,false)", [application]);
      let committed = false;
      const writing = writer.query("UPDATE access_policy SET name='committed-1',config=$1,updated_at=clock_timestamp() WHERE policy_type=$2", [
        { allow_provinces: ["北京"], block_unknown_region: true }, shared.POLICY_TYPE,
      ]).then(() => { committed = true; });
      await waitForWriter(application); assert.equal(committed, false);
      const c = instance();
      assert.equal((await c.getAccessPolicy()).name, "initial", "a reader overlapping an uncommitted write may see the prior policy");
      await writing;
      for (const api of [a, b, c]) {
        const policy = await api.getAccessPolicy();
        assert.equal(policy.name, "committed-1"); assert.deepEqual(policy.config.allowProvinces, ["北京"]);
      }
      console.log(JSON.stringify({ evidence: "policy-leases", coldRequests: 31, coldTransactions: 2, hotReads: 60, hotDatabaseAcquisitions: 0, instances: 2, postCommitStaleReads: 0 }));
    } finally { writer.release(); }
  } finally { databasePool.removeListener("acquire", acquire); }
});

test("a committed lease survives reader disconnect and policy writes wait before exposing the new row", { timeout: 15_000 }, async () => {
  // An exited reader holds no advisory lock. Only its persisted lease remains.
  await pool.query("INSERT INTO access_policy_cache_lease(instance_id,expires_at) VALUES($1,clock_timestamp()+interval '300 milliseconds')", [randomUUID()]);
  const writer = await pool.connect(), application = "policy-disconnected-" + randomUUID();
  try {
    await writer.query("SELECT set_config('application_name',$1,false)", [application]);
    let committed = false;
    const writing = writer.query("UPDATE access_policy SET name='after-disconnect' WHERE policy_type=$1", [shared.POLICY_TYPE]).then(() => { committed = true; });
    await waitForWriter(application); assert.equal(committed, false);
    assert.equal((await pool.query("SELECT name FROM access_policy WHERE policy_type=$1", [shared.POLICY_TYPE])).rows[0].name, "committed-1");
    await writing;
    assert.equal((await instance().getAccessPolicy()).name, "after-disconnect");
  } finally { writer.release(); }
});

test("rolled-back policy writes never leak their new config and release the exclusive gate", { timeout: 15_000 }, async () => {
  const api = instance(); await api.getAccessPolicy();
  const writer = await pool.connect();
  try {
    await writer.query("BEGIN");
    await writer.query("UPDATE access_policy SET name='never-committed' WHERE policy_type=$1", [shared.POLICY_TYPE]);
    assert.equal((await api.getAccessPolicy()).name, "after-disconnect");
    await writer.query("ROLLBACK");
    assert.equal((await api.getAccessPolicy()).name, "after-disconnect");
  } finally { await writer.query("ROLLBACK"); writer.release(); }
});

test("late cold-load completion cannot install or return a snapshot after its writer has committed", { timeout: 15_000 }, async context => {
  const database = getDb();
  let markLoaded!: () => void, resumeLoad!: () => void;
  const loaded = new Promise<void>(resolve => { markLoaded = resolve; });
  const resume = new Promise<void>(resolve => { resumeLoad = resolve; });
  context.signal.addEventListener("abort", () => resumeLoad(), { once: true });
  let delay = true;
  const delayed = new Proxy(database, { get(target, property) {
    if (property === "transaction") return async (...args: Parameters<typeof database.transaction>) => {
      const result = await database.transaction(...args);
      if (delay) { delay = false; markLoaded(); await resume; }
      return result;
    };
    return Reflect.get(target, property);
  } });
  const api = instance({ database: () => delayed });
  const oldRequest = api.getAccessPolicy(); await loaded;
  try {
    await pool.query("UPDATE access_policy SET name='after-delayed-load' WHERE policy_type=$1", [shared.POLICY_TYPE]);
    const requestAfterCommit = api.getAccessPolicy();
    resumeLoad();
    assert.equal((await oldRequest).name, "after-delayed-load");
    assert.equal((await requestAfterCommit).name, "after-delayed-load");
    assert.equal((await api.getAccessPolicy()).name, "after-delayed-load");
  } finally { resumeLoad(); await oldRequest.catch(() => {}); }
});

test("only the approved live lease can serve during DB failure; expired loads fail closed and recover", { timeout: 15_000 }, async () => {
  let unavailable = false, offset = 0;
  const api = instance({ now: () => performance.now() + offset, database: () => {
    if (unavailable) throw new Error("synthetic policy DB unavailable");
    return getDb();
  } });
  const current = await api.getAccessPolicy();
  unavailable = true;
  assert.equal((await api.getAccessPolicy()).name, current.name, "a still-live read lease is the approved bounded failure behavior");
  offset += 901;
  await assert.rejects(api.getAccessPolicy(), /synthetic policy DB unavailable/);
  await assert.rejects(api.getAccessPolicy(), /synthetic policy DB unavailable/);
  unavailable = false;
  assert.equal((await api.getAccessPolicy()).name, current.name, "rejected cold load must not poison later retries");
});

test("simultaneous first reads initialize one policy without duplicate races and normal updates clear their cache", { timeout: 15_000 }, async () => {
  await pool.query("DELETE FROM access_policy WHERE policy_type=$1", [shared.POLICY_TYPE]);
  const peers = Array.from({ length: 8 }, () => instance());
  const policies = await Promise.all(peers.map(api => api.getAccessPolicy()));
  assert.equal(new Set(policies.map(policy => policy.id)).size, 1);
  assert.ok(policies.every(policy => Number.isSafeInteger(policy.id)));
  assert.equal((await pool.query("SELECT count(*)::int AS total FROM access_policy WHERE policy_type=$1", [shared.POLICY_TYPE])).rows[0].total, 1);
  const api = peers[0]; await api.getAccessPolicy();
  const updated = await api.updateAccessPolicy({ config: { allowProvinces: ["浙江"] } });
  assert.deepEqual(updated.config.allowProvinces, ["浙江"]);
  assert.equal(updated.config.allowWhitelist, policies[0].config.allowWhitelist);
  assert.deepEqual((await api.getAccessPolicy()).config.allowProvinces, ["浙江"]);
});
