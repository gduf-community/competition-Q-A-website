import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { assertDatabaseUrl } from "@/lib/db/config";
import * as schema from "@/lib/db/schema";

type DrizzleDatabase = ReturnType<typeof drizzle<typeof schema>>;
export type Database = DrizzleDatabase;

const globalForDb = globalThis as unknown as {
  __competitionPool?: Pool;
  __competitionDb?: DrizzleDatabase;
};

function parseIntegerEnv(name: string, fallback: number) {
  const value = Number(process.env[name] ?? "");
  if (!Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.floor(value);
}

function createDatabase() {
  const pool = new Pool({
    connectionString: assertDatabaseUrl(),
    ssl: process.env.PG_SSL === "1" || process.env.PG_SSL === "true"
      ? { rejectUnauthorized: false }
      : false,
    max: parseIntegerEnv("PG_POOL_MAX", 10),
    idleTimeoutMillis: parseIntegerEnv("PG_IDLE_TIMEOUT_MS", 30_000),
    connectionTimeoutMillis: parseIntegerEnv("PG_CONNECTION_TIMEOUT_MS", 10_000),
    keepAlive: true,
  });

  const database = drizzle(pool, { schema });
  return { pool, database };
}

function getDatabase() {
  if (!globalForDb.__competitionDb || !globalForDb.__competitionPool) {
    const { pool, database } = createDatabase();
    globalForDb.__competitionPool = pool;
    globalForDb.__competitionDb = database;
  }

  return globalForDb.__competitionDb;
}

export function getDb() {
  assertDatabaseUrl();
  return getDatabase();
}
