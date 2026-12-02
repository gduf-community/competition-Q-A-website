import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import pg from "pg";

const LOCK = [761672, 1];
const LEDGER = "public.schema_migration";

function fail(message) {
  throw Object.assign(new Error(message), { name: "MigrationError" });
}

export async function loadMigrations(directory) {
  const names = (await readdir(directory)).filter(name => name.endsWith(".sql")).sort();
  return Promise.all(names.map(async version => {
    if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(version)) fail("Invalid migration filename");
    const sql = (await readFile(path.join(directory, version), "utf8")).replaceAll("\r\n", "\n");
    return { version, sql, sha256: createHash("sha256").update(sql).digest("hex") };
  }));
}

async function ledgerExists(client) {
  return (await client.query("SELECT to_regclass($1) IS NOT NULL AS found", [LEDGER])).rows[0].found;
}

async function hasUserObjects(client) {
  return (await client.query(
    "SELECT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace " +
    "WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema') OR " +
    "EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace " +
    "WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' AND t.typtype IN ('e','d')) OR " +
    "EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace " +
    "WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema') AS found",
  )).rows[0].found;
}

function completedMigrations(rows, migrations) {
  const completed = new Map();
  for (const row of rows.filter(row => ["applied", "baselined"].includes(row.status))) {
    const file = migrations.find(file => file.version === row.version);
    if (!file) fail("Applied migration is missing: " + row.version);
    if (row.sha256 !== file.sha256) fail("Applied migration checksum changed: " + row.version);
    completed.set(row.version, row.status);
  }
  return completed;
}

/** @param {Awaited<ReturnType<typeof loadMigrations>>} migrations */
export async function migrationStatus(client, migrations) {
  const exists = await ledgerExists(client);
  const rows = exists ? (await client.query("SELECT version, sha256, status FROM " + LEDGER + " ORDER BY id")).rows : [];
  const completed = completedMigrations(rows, migrations);
  return {
    requiresBaseline: !exists && await hasUserObjects(client),
    migrations: migrations.map(file => ({
      version: file.version, sha256: file.sha256,
      status: completed.get(file.version) ?? rows.findLast(row => row.version === file.version)?.status ?? "pending",
    })),
  };
}

/** @param {{mode?: string, baseline?: {version: number, migrations: Array<{version: string, sha256: string}>}}} options */
export async function runMigrations(client, migrations, options = {}) {
  const { mode = "apply", baseline } = options;
  if (!["apply", "baseline"].includes(mode)) fail("Unknown migration mode");
  if (mode === "baseline" && (
    baseline?.version !== 1 || !Array.isArray(baseline.migrations) || !baseline.migrations.length ||
    baseline.migrations.length > migrations.length ||
    baseline.migrations.some((file, index) =>
      !file || file.version !== migrations[index].version || file.sha256 !== migrations[index].sha256)
  )) fail("Baseline must be an approved, checksum-matched prefix of the current migration manifest");

  const locked = (await client.query("SELECT pg_try_advisory_lock($1, $2) AS locked", LOCK)).rows[0].locked;
  if (!locked) fail("Another migration runner holds the database lock");
  try {
    const exists = await ledgerExists(client);
    const rows = exists ? (await client.query("SELECT version, sha256, status FROM " + LEDGER + " ORDER BY id")).rows : [];
    const completed = completedMigrations(rows, migrations);
    if (mode === "baseline" && rows.length) fail("Baseline is allowed only before the first migration attempt");
    if (!exists) {
      const populated = await hasUserObjects(client);
      if (mode === "apply" && populated) fail("Existing database requires an explicitly reviewed baseline; historical SQL was not executed");
      if (mode === "baseline" && !populated) fail("Cannot baseline an empty database");
    }
    const latest = [...completed.keys()].sort().at(-1);
    if (mode === "apply" && migrations.some(file => !completed.has(file.version) && latest && file.version < latest)) {
      fail("Pending migration precedes the applied history; reconcile the baseline instead of replaying historical SQL");
    }

    await client.query("BEGIN");
    try {
      await client.query(
        "CREATE TABLE IF NOT EXISTS " + LEDGER + " (" +
        "id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, version text NOT NULL, sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'), " +
        "status text NOT NULL CHECK (status IN ('running','applied','baselined','failed','interrupted')), " +
        "started_at timestamptz NOT NULL DEFAULT clock_timestamp(), finished_at timestamptz, error_code text)",
      );
      await client.query("CREATE UNIQUE INDEX IF NOT EXISTS schema_migration_completed_version ON " + LEDGER +
        " (version) WHERE status IN ('applied','baselined')");
      // The session lock is released only after the previous runner's transaction ends.
      // A committed SQL file and its applied marker therefore cannot be retried as interrupted.
      await client.query("UPDATE " + LEDGER + " SET status='interrupted', finished_at=clock_timestamp() WHERE status='running'");

      if (mode === "baseline") {
        for (const file of baseline.migrations) {
          await client.query("INSERT INTO " + LEDGER +
            " (version, sha256, status, finished_at) VALUES ($1,$2,'baselined',clock_timestamp())", [file.version, file.sha256]);
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
    if (mode === "apply") {
      for (const file of migrations.filter(file => !completed.has(file.version))) {
        const attempt = (await client.query("INSERT INTO " + LEDGER +
          " (version, sha256, status) VALUES ($1,$2,'running') RETURNING id", [file.version, file.sha256])).rows[0].id;
        try {
          await client.query("BEGIN");
          await client.query(file.sql);
          await client.query("UPDATE " + LEDGER +
            " SET status='applied', finished_at=clock_timestamp() WHERE id=$1 AND status='running'", [attempt]);
          await client.query("COMMIT");
        } catch (error) {
          try { await client.query("ROLLBACK"); } catch { /* A disconnected session is reconciled by the next runner. */ }
          try {
            await client.query("UPDATE " + LEDGER +
              " SET status='failed', finished_at=clock_timestamp(), error_code=$2 WHERE id=$1 AND status='running'",
            [attempt, /^[A-Z0-9]{5}$/.test(error?.code ?? "") ? error.code : null]);
          } catch { /* Keep the durable running attempt if the database is unavailable. */ }
          throw Object.assign(new Error("Migration failed: " + file.version, { cause: error }), { name: "MigrationError" });
        }
      }
    }
    return await migrationStatus(client, migrations);
  } finally {
    try { await client.query("SELECT pg_advisory_unlock($1, $2)", LOCK); } catch { /* client.end releases a broken session. */ }
  }
}

export async function main(args = process.argv.slice(2)) {
  const mode = args[0] ?? "--status";
  if (!["--status", "--manifest", "--apply", "--baseline"].includes(mode) ||
      args.length > (mode === "--baseline" ? 2 : 1) || mode === "--baseline" && !args[1]) {
    fail("Usage: node scripts/apply-migration.mjs [--status|--manifest|--apply|--baseline approved-manifest.json]");
  }
  const migrations = await loadMigrations(path.join(process.cwd(), "src/lib/db/migrations"));
  if (mode === "--manifest") {
    console.log(JSON.stringify({ version: 1, migrations: migrations.map(({ version, sha256 }) => ({ version, sha256 })) }, null, 2));
    return;
  }
  if (process.env.MIGRATION_ALLOW_EXISTING_OBJECT_CONFLICTS === "true") {
    fail("Existing-object conflict skipping is retired; reconcile an explicit baseline");
  }
  // Do not source .env or fall back to the application's DATABASE_URL/PG*.
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) fail("MIGRATION_DATABASE_URL must explicitly select the target database");
  const url = new URL(connectionString);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || url.pathname.length < 2) {
    fail("Invalid migration database connection");
  }
  const baseline = mode === "--baseline" ? JSON.parse(await readFile(args[1], "utf8")) : undefined;
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 5000, application_name: "competition-schema-migration" });
  try {
    await client.connect();
    await client.query(mode === "--status" ? "SET default_transaction_read_only = on" : "SET lock_timeout = '5s'");
    const result = mode === "--status" ? await migrationStatus(client, migrations)
      : await runMigrations(client, migrations, { mode: mode === "--baseline" ? "baseline" : "apply", baseline });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await client.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    // Driver messages can contain connection details or SQL data. Keep CLI failures generic.
    console.error("[migration] Failed: " + (error.name === "MigrationError" ? error.message : "check arguments, connection, ledger and manifest"));
    process.exitCode = 1;
  });
}
