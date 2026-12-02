import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test, type TestContext } from "node:test";
import { Client } from "pg";
import { loadMigrations, migrationStatus, runMigrations } from "../../scripts/apply-migration.mjs";

const rawUrl = process.env.TEST_DATABASE_URL;
if (!rawUrl) throw new Error("TEST_DATABASE_URL is required for disposable migration tests");
const target = new URL(rawUrl);
if (!["postgres:", "postgresql:"].includes(target.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) ||
    !/^\/[a-z0-9_]+_test$/.test(target.pathname) || target.search) {
  throw new Error("Migration tests require an explicit loopback PostgreSQL *_test database");
}

async function fixture(t: TestContext, sql: Record<string, string>) {
  const admin = new Client({ connectionString: rawUrl, connectionTimeoutMillis: 5000 });
  await admin.connect();
  const name = "migration_" + randomUUID().replaceAll("-", "") + "_test";
  await admin.query('CREATE DATABASE "' + name + '"');
  const url = new URL(target);
  url.pathname = "/" + name;
  const client = new Client({ connectionString: url.toString(), connectionTimeoutMillis: 5000 });
  const directory = await mkdtemp(path.join(os.tmpdir(), "competition-migrations-"));
  t.after(async () => {
    await client.end();
    try { await admin.query('DROP DATABASE "' + name + '"'); }
    finally { await admin.end(); }
    if (path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith("competition-migrations-")) {
      throw new Error("Unexpected migration fixture cleanup path");
    }
    await rm(directory, { recursive: true, force: true });
  });
  await client.connect();
  for (const [file, text] of Object.entries(sql)) await writeFile(path.join(directory, file), text);
  return { client, directory, connectionString: url.toString(), migrations: await loadMigrations(directory) };
}

test("migration status is read-only and fresh/repeat application executes non-idempotent SQL exactly once", async t => {
  const { client, migrations } = await fixture(t, {
    "0000_first.sql": "CREATE TABLE counter (value int); INSERT INTO counter VALUES (1)",
    "0001_next.sql": "INSERT INTO counter VALUES (2)",
  });
  assert.deepEqual((await migrationStatus(client, migrations)).migrations.map(file => file.status), ["pending", "pending"]);
  assert.equal((await client.query("SELECT to_regclass('public.schema_migration') AS ledger")).rows[0].ledger, null);
  await runMigrations(client, migrations);
  await runMigrations(client, migrations);
  assert.deepEqual((await client.query("SELECT value FROM counter ORDER BY value")).rows, [{ value: 1 }, { value: 2 }]);
  assert.deepEqual((await client.query("SELECT status FROM schema_migration ORDER BY id")).rows, [{ status: "applied" }, { status: "applied" }]);
});

test("failed SQL rolls back while its attempt survives; retry preserves failure history and skips prior success", async t => {
  const f = await fixture(t, {
    "0000_first.sql": "CREATE TABLE counter (value int); INSERT INTO counter VALUES (1)",
    "0001_next.sql": "INSERT INTO counter VALUES (2); SELECT 1/0",
  });
  await assert.rejects(runMigrations(f.client, f.migrations), /Migration failed: 0001_next.sql/);
  assert.deepEqual((await f.client.query("SELECT value FROM counter")).rows, [{ value: 1 }]);
  assert.deepEqual((await f.client.query("SELECT status, error_code FROM schema_migration ORDER BY id")).rows,
    [{ status: "applied", error_code: null }, { status: "failed", error_code: "22012" }]);
  await writeFile(path.join(f.directory, "0001_next.sql"), "INSERT INTO counter VALUES (2)");
  await runMigrations(f.client, await loadMigrations(f.directory));
  assert.equal((await f.client.query("SELECT count(*)::int AS n FROM counter")).rows[0].n, 2);
  assert.deepEqual((await f.client.query("SELECT status FROM schema_migration ORDER BY id")).rows.map(row => row.status), ["applied", "failed", "applied"]);
});

test("checksum drift, missing history and backdated files block before any pending SQL executes", async t => {
  const f = await fixture(t, { "0001_first.sql": "CREATE TABLE counter (value int)" });
  await runMigrations(f.client, f.migrations);
  await assert.rejects(runMigrations(f.client, [{ ...f.migrations[0], sha256: "a".repeat(64) }]), /checksum changed/);
  await assert.rejects(runMigrations(f.client, []), /Applied migration is missing/);
  await writeFile(path.join(f.directory, "0000_backdated.sql"), "INSERT INTO counter VALUES (1)");
  await assert.rejects(runMigrations(f.client, await loadMigrations(f.directory)), /precedes the applied history/);
  assert.equal((await f.client.query("SELECT count(*)::int AS n FROM counter")).rows[0].n, 0);
});

test("existing databases require an approved exact baseline; baseline records history without executing historical SQL", async t => {
  const f = await fixture(t, {
    "0000_first.sql": "CREATE TABLE counter (value int)",
    "0001_next.sql": "INSERT INTO counter VALUES (2)",
  });
  await f.client.query("CREATE TABLE counter (value int); INSERT INTO counter VALUES (1)");
  assert.equal((await migrationStatus(f.client, f.migrations)).requiresBaseline, true);
  await assert.rejects(runMigrations(f.client, f.migrations), /requires an explicitly reviewed baseline/);
  const baseline = { version: 1, migrations: f.migrations.slice(0, 1).map(({ version, sha256 }) => ({ version, sha256 })) };
  await assert.rejects(runMigrations(f.client, f.migrations, {
    mode: "baseline", baseline: { ...baseline, migrations: [{ ...baseline.migrations[0], sha256: "a".repeat(64) }] },
  }), /checksum-matched prefix/);
  assert.equal((await f.client.query("SELECT to_regclass('public.schema_migration') AS ledger")).rows[0].ledger, null);
  await runMigrations(f.client, f.migrations, { mode: "baseline", baseline });
  assert.deepEqual((await f.client.query("SELECT value FROM counter")).rows, [{ value: 1 }]);
  await runMigrations(f.client, f.migrations);
  assert.deepEqual((await f.client.query("SELECT value FROM counter ORDER BY value")).rows, [{ value: 1 }, { value: 2 }]);
  await assert.rejects(runMigrations(f.client, f.migrations, { mode: "baseline", baseline }), /only before the first/);
});

test("baseline initialization is atomic and refuses to stamp an empty database", async t => {
  const f = await fixture(t, { "0000_first.sql": "CREATE TABLE counter (value int)" });
  const baseline = { version: 1, migrations: f.migrations.map(({ version, sha256 }) => ({ version, sha256 })) };
  await assert.rejects(runMigrations(f.client, f.migrations, { mode: "baseline", baseline }), /empty database/);
  await f.client.query("CREATE TABLE counter (value int)");
  const failing = { query: async (sql: string, params?: unknown[]) => {
    if (sql.startsWith("INSERT INTO public.schema_migration")) throw new Error("synthetic baseline interruption");
    return f.client.query(sql, params);
  } };
  await assert.rejects(runMigrations(failing, f.migrations, { mode: "baseline", baseline }), /baseline interruption/);
  assert.equal((await f.client.query("SELECT to_regclass('public.schema_migration') AS ledger")).rows[0].ledger, null);
  await assert.rejects(runMigrations(f.client, f.migrations), /requires an explicitly reviewed baseline/);
});

test("two real runners cannot execute migrations concurrently", async t => {
  const f = await fixture(t, { "0000_first.sql": "SELECT pg_sleep(1); CREATE TABLE counter (value int)" });
  const other = new Client({ connectionString: f.connectionString });
  await other.connect();
  const pid = (await f.client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  const applying = runMigrations(f.client, f.migrations);
  try {
    let locked = false;
    for (let attempts = 0; attempts < 100 && !locked; attempts++) {
      locked = (await other.query("SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND granted) AS locked", [pid])).rows[0].locked;
      if (!locked) await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(locked, true, "first runner acquired its actual database lock");
    await assert.rejects(runMigrations(other, f.migrations), /Another migration runner/);
  } finally { await applying; await other.end(); }
});

test("an interrupted transaction is retried only after its session ends and retains its interrupted record", async t => {
  const f = await fixture(t, {
    "0000_first.sql": "CREATE TABLE counter (value int)",
    "0001_next.sql": "INSERT INTO counter VALUES (1)",
  });
  await runMigrations(f.client, f.migrations.slice(0, 1));
  const lost = new Client({ connectionString: f.connectionString });
  await lost.connect();
  await lost.query("INSERT INTO schema_migration (version,sha256,status) VALUES ($1,$2,'running')", [f.migrations[1].version, f.migrations[1].sha256]);
  await lost.query("BEGIN; INSERT INTO counter VALUES (999)");
  await lost.end();
  await runMigrations(f.client, f.migrations);
  assert.deepEqual((await f.client.query("SELECT value FROM counter")).rows, [{ value: 1 }]);
  assert.deepEqual((await f.client.query("SELECT status FROM schema_migration ORDER BY id")).rows.map(row => row.status), ["applied", "interrupted", "applied"]);
});

test("a lost COMMIT acknowledgement never reclassifies or replays a successfully committed SQL file", async t => {
  const f = await fixture(t, { "0000_first.sql": "CREATE TABLE counter (value int); INSERT INTO counter VALUES (1)" });
  let commits = 0;
  const uncertain = { query: async (sql: string, params?: unknown[]) => {
    const result = await f.client.query(sql, params);
    if (sql === "COMMIT" && ++commits === 2) throw new Error("synthetic lost COMMIT acknowledgement");
    return result;
  } };
  await assert.rejects(runMigrations(uncertain, f.migrations), /Migration failed/);
  assert.deepEqual((await f.client.query("SELECT status FROM schema_migration")).rows, [{ status: "applied" }]);
  await runMigrations(f.client, f.migrations);
  assert.equal((await f.client.query("SELECT count(*)::int AS n FROM counter")).rows[0].n, 1);
});

test("LF and CRLF share a checksum and CLI refuses ambient application database configuration", async t => {
  const f = await fixture(t, { "0000_first.sql": "CREATE TABLE counter (value int);\nINSERT INTO counter VALUES (1);\n" });
  await runMigrations(f.client, f.migrations);
  await writeFile(path.join(f.directory, "0000_first.sql"), f.migrations[0].sql.replaceAll("\n", "\r\n"));
  const normalized = await loadMigrations(f.directory);
  assert.equal(normalized[0].sha256, f.migrations[0].sha256);
  await runMigrations(f.client, normalized);
  const result = spawnSync(process.execPath, ["scripts/apply-migration.mjs", "--apply"], {
    encoding: "utf8", env: { ...process.env, DATABASE_URL: f.connectionString, MIGRATION_DATABASE_URL: "", MIGRATION_ALLOW_EXISTING_OBJECT_CONFLICTS: "false" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /MIGRATION_DATABASE_URL must explicitly/);
});
