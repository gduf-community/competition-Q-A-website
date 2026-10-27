import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";

import { assertDatabaseUrl } from "@/lib/db/config";
import * as schema from "@/lib/db/schema";

type DrizzleDatabase = ReturnType<typeof drizzle<typeof schema>>;
export type Database = DrizzleDatabase;

type ConnectCallback = Parameters<Pool["connect"]>[0];

class ObservedPool extends Pool {
  readonly acquisitions = { count: 0, errors: 0, totalMs: 0, maxMs: 0 };

  connect(): Promise<PoolClient>;
  connect(callback: ConnectCallback): void;
  connect(callback?: ConnectCallback): Promise<PoolClient> | void {
    const started = performance.now();
    const observe: ConnectCallback = (error, client, release) => {
      const ms = performance.now() - started;
      this.acquisitions.count++;
      this.acquisitions.errors += Number(Boolean(error));
      this.acquisitions.totalMs += ms;
      this.acquisitions.maxMs = Math.max(this.acquisitions.maxMs, ms);
      if (error || ms >= 1000) console.warn("[db:pool:acquire]", JSON.stringify({
        acquireMs: ms, error: error?.name, total: this.totalCount,
        active: this.totalCount - this.idleCount, idle: this.idleCount, waiting: this.waitingCount,
      }));
      callback!(error, client, release);
    };
    if (callback) return super.connect(observe);
    return new Promise<PoolClient>((resolve, reject) => {
      callback = (error, client) => error ? reject(error) : resolve(client!);
      super.connect(observe);
    });
  }
}

const globalForDb = globalThis as unknown as {
  __competitionPool?: ObservedPool;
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
  const pool = new ObservedPool({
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

/** Process-local counters only; never open a connection or include SQL/credentials. */
export function getDatabasePoolMetrics() {
  const pool = globalForDb.__competitionPool;
  if (!pool) return null;
  return {
    max: pool.options.max, total: pool.totalCount, idle: pool.idleCount,
    active: pool.totalCount - pool.idleCount, waiting: pool.waitingCount,
    acquisition: { ...pool.acquisitions },
  };
}
