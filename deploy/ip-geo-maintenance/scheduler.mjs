import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

// UTC Sunday 19:00 = Monday 03:00 Asia/Shanghai. No immediate run/catch-up.
export function nextMaintenanceAt(now = new Date()) {
  const next = new Date(now);
  next.setUTCHours(19, 0, 0, 0);
  next.setUTCDate(next.getUTCDate() + (7 - next.getUTCDay()) % 7);
  if (next <= now) next.setUTCDate(next.getUTCDate() + 7);
  return next;
}

// Do not forward API authentication, storage, or unrelated service credentials.
export function maintenanceEnvironment(env) {
  const names = ["PATH", "TZ", "NODE_EXTRA_CA_CERTS", "IP_GEO_DATABASE_URL", "PG_SSL",
    "IP_GEO_RETENTION_DAYS", "IP_GEO_DAILY_BUDGET", "IP_GEO_QPS", "IP_GEO_TIMEOUT_MS",
    "IP_GEO_BATCH_SIZE", "IP_GEO_LOCAL_TTL_DAYS", "IP_GEO_REFRESH_DAYS",
    "IP_GEO_DATASET_MAX_AGE_DAYS", "SECURITY_GEO_CIDR_MAP"];
  return { ...Object.fromEntries(names.filter(name => env[name] !== undefined).map(name => [name, env[name]])),
    NODE_ENV: "production", IP_GEO_WORKER_ENABLED: "false", IP_GEO_TENCENT_TERMS_CONFIRMED: "false" };
}

function main() {
  let timer;
  let child;
  let deadline;
  let stopping = false;
  const log = (state, extra = {}) => console.log(JSON.stringify({ time: new Date().toISOString(), state, ...extra }));
  const enabled = process.env.IP_GEO_MAINTENANCE_SCHEDULE_ENABLED === "true";
  // This entrypoint can never enable Tencent, even if incorrectly injected.
  const childEnv = maintenanceEnvironment(process.env);
  const schedule = () => {
    if (stopping) return;
    const next = nextMaintenanceAt();
    log("scheduled", { nextRun: next.toISOString() });
    timer = setTimeout(run, next.getTime() - Date.now());
  };
  const run = () => {
    if (stopping || child) return;
    log("maintenance_started");
    // Call the exact package command; never the enrichment command or API start.
    child = spawn("pnpm", ["ip-geo:maintain"], { cwd: "/app", env: childEnv, stdio: "inherit", detached: true });
    const stopChild = (signal) => {
      if (child?.pid) { try { process.kill(-child.pid, signal); } catch { /* already exited */ } }
    };
    deadline = setTimeout(() => { log("maintenance_timeout"); stopChild("SIGKILL"); }, 10 * 60_000);
    child.once("error", () => { log("maintenance_spawn_failed"); });
    child.once("close", (code, signal) => {
      clearTimeout(deadline);
      child = undefined;
      log("maintenance_finished", { success: code === 0 && signal === null, code, signal });
      if (!stopping) schedule();
    });
  };
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => {
    stopping = true;
    clearTimeout(timer);
    clearInterval(timer);
    clearTimeout(deadline);
    if (child?.pid) {
      try { process.kill(-child.pid, "SIGTERM"); } catch { /* already exited */ }
      deadline = setTimeout(() => {
        if (child?.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* already exited */ } }
      }, 5000);
      deadline.unref();
    }
  });
  if (!enabled) {
    log("paused");
    // A service remains alive while paused, without importing DB code or opening sockets.
    timer = setInterval(() => log("paused"), 60 * 60_000);
  } else {
    if (!process.env.IP_GEO_DATABASE_URL) throw new Error("IP_GEO_DATABASE_URL is required when scheduling is enabled");
    schedule();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
