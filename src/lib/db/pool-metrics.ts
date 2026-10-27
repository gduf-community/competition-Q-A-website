import type { Pool } from "pg";
import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";

type ConnectCallback = Parameters<Pool["connect"]>[0];
const globalMetrics = globalThis as unknown as {
  __competitionPoolMetrics?: {
    pool: Pool;
    acquisition: { count: number; errors: number; totalMs: number; maxMs: number };
  };
};

/** Observe the existing pool after the awards guard; never replace its configuration or clients. */
export function observeDatabasePool() {
  if (isDemoDataEnabled()) return;
  const pool = getDb().$client as Pool;
  if (globalMetrics.__competitionPoolMetrics?.pool === pool) return;
  const acquisition = { count: 0, errors: 0, totalMs: 0, maxMs: 0 };
  const connect = pool.connect.bind(pool);
  pool.connect = ((callback?: ConnectCallback) => {
    const started = performance.now();
    const observe = (done: ConnectCallback) => connect((error, client, release) => {
      const ms = performance.now() - started;
      acquisition.count++;
      acquisition.errors += Number(Boolean(error));
      acquisition.totalMs += ms;
      acquisition.maxMs = Math.max(acquisition.maxMs, ms);
      if (error || ms >= 1000) console.warn("[db:pool:acquire]", JSON.stringify({
        acquireMs: ms, error: error?.name, total: pool.totalCount,
        active: pool.totalCount - pool.idleCount, idle: pool.idleCount, waiting: pool.waitingCount,
      }));
      done(error, client, release);
    });
    if (callback) return observe(callback);
    return new Promise((resolve, reject) => observe((error, client) => error ? reject(error) : resolve(client!)));
  }) as Pool["connect"];
  globalMetrics.__competitionPoolMetrics = { pool, acquisition };
}

/** Process-local counters only; never open a connection or include SQL/credentials. */
export function getDatabasePoolMetrics() {
  const observed = globalMetrics.__competitionPoolMetrics;
  if (!observed) return null;
  const { pool, acquisition } = observed;
  return {
    max: pool.options.max, total: pool.totalCount, idle: pool.idleCount,
    active: pool.totalCount - pool.idleCount, waiting: pool.waitingCount,
    acquisition: { ...acquisition },
  };
}
