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

export function scheduledJob(env) {
  const mode = env.IP_GEO_JOB_MODE ?? "maintain";
  if (!["maintain", "enrich"].includes(mode)) throw new Error("Invalid IP_GEO_JOB_MODE");
  const enabled = env.IP_GEO_MAINTENANCE_SCHEDULE_ENABLED === "true";
  const childEnv = maintenanceEnvironment(env);
  if (enabled && mode === "enrich") {
    if (env.IP_GEO_WORKER_ENABLED !== "true" || env.IP_GEO_TENCENT_TERMS_CONFIRMED !== "true" ||
        !env.TENCENT_MAP_KEY?.trim()) throw new Error("Enrichment requires worker, terms confirmation and key");
    Object.assign(childEnv, { IP_GEO_WORKER_ENABLED: "true", IP_GEO_TENCENT_TERMS_CONFIRMED: "true",
      TENCENT_MAP_KEY: env.TENCENT_MAP_KEY });
  }
  if (enabled && !env.IP_GEO_DATABASE_URL) throw new Error("IP_GEO_DATABASE_URL is required when scheduling is enabled");
  return { enabled, mode, command: `ip-geo:${mode}`, childEnv };
}

export function startScheduler(env = process.env, runtime = {}) {
  const { spawn: launch = spawn, now = () => new Date(),
    setTimeout: later = setTimeout, clearTimeout: cancel = clearTimeout,
    setInterval: repeat = setInterval, clearInterval: cancelRepeat = clearInterval,
    log = (state, extra = {}) => console.log(JSON.stringify({ time: now().toISOString(), state, ...extra })) } = runtime;
  const { enabled, mode, command, childEnv } = scheduledJob(env);
  const eventPrefix = mode === "maintain" ? "maintenance" : "enrich";
  let timer;
  let child;
  let deadline;
  let stopping = false;
  const schedule = () => {
    if (stopping) return;
    const next = nextMaintenanceAt(now());
    log("scheduled", { mode, nextRun: next.toISOString() });
    timer = later(run, next.getTime() - now().getTime());
  };
  const run = () => {
    if (stopping || child) return;
    log(`${eventPrefix}_started`);
    child = launch("pnpm", [command], { cwd: "/app", env: childEnv, stdio: "inherit", detached: true });
    const stopChild = (signal) => {
      if (child?.pid) { try { process.kill(-child.pid, signal); } catch { /* already exited */ } }
    };
    deadline = later(() => { log(`${eventPrefix}_timeout`); stopChild("SIGKILL"); }, 10 * 60_000);
    child.once("error", () => { log(`${eventPrefix}_spawn_failed`); });
    child.once("close", (code, signal) => {
      cancel(deadline);
      child = undefined;
      log(`${eventPrefix}_finished`, { success: code === 0 && signal === null, code, signal });
      if (!stopping) schedule();
    });
  };
  const stop = () => {
    stopping = true;
    cancel(timer);
    cancelRepeat(timer);
    cancel(deadline);
    if (child?.pid) {
      try { process.kill(-child.pid, "SIGTERM"); } catch { /* already exited */ }
      deadline = later(() => {
        if (child?.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* already exited */ } }
      }, 5000);
      deadline.unref();
    }
  };
  if (!enabled) {
    log("paused");
    // A service remains alive while paused, without importing DB code or opening sockets.
    timer = repeat(() => log("paused"), 60 * 60_000);
  } else {
    schedule();
  }
  return { stop };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const scheduler = startScheduler();
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, scheduler.stop);
}
