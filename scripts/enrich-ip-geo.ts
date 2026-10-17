import { Pool } from "pg";
import { runIpGeoWorker } from "../src/server/services/security-ip-geo-worker";

async function main() {
  const maintenanceOnly = process.argv.includes("--maintenance-only");
  if (process.argv.slice(2).some(arg => arg !== "--maintenance-only")) throw new Error("Unknown worker argument");
  if (!maintenanceOnly && (process.env.IP_GEO_WORKER_ENABLED !== "true" ||
    process.env.IP_GEO_TENCENT_TERMS_CONFIRMED !== "true" || !process.env.TENCENT_MAP_KEY?.trim())) {
    console.log(JSON.stringify({ state: "disabled" })); return;
  }
  const connectionString = process.env.IP_GEO_DATABASE_URL;
  if (!connectionString) throw new Error("IP_GEO_DATABASE_URL is required");
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5000,
    statement_timeout: 10_000, ssl: process.env.PG_SSL === "true" || process.env.PG_SSL === "1"
      ? { rejectUnauthorized: true } : false });
  try { console.log(JSON.stringify(await runIpGeoWorker(pool, { maintenanceOnly }))); }
  finally { await pool.end(); }
}

void main().catch(() => { console.error("[ip-geo] worker failed; inspect private database/scheduler health"); process.exitCode = 1; });
