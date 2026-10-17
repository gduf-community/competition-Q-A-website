import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { nextMaintenanceAt, maintenanceEnvironment, scheduledJob, startScheduler } from "../../deploy/ip-geo-maintenance/scheduler.mjs";

test("weekly maintenance uses UTC boundaries and never catches up on startup", () => {
  for (const [input, expected] of [
    ["2026-10-17T03:00:00Z", "2026-10-18T19:00:00.000Z"],
    ["2026-10-18T18:59:59.999Z", "2026-10-18T19:00:00.000Z"],
    ["2026-10-18T19:00:00Z", "2026-10-25T19:00:00.000Z"],
    ["2026-10-19T03:00:00+08:00", "2026-10-25T19:00:00.000Z"],
    ["2026-12-31T23:59:59Z", "2027-01-03T19:00:00.000Z"],
  ]) assert.equal(nextMaintenanceAt(new Date(input)).toISOString(), expected);
});

test("child environment excludes unrelated credentials and forces Tencent off", () => {
  const env = maintenanceEnvironment({ PATH: "/synthetic/bin", IP_GEO_DATABASE_URL: "synthetic",
    PG_SSL: "true", IP_GEO_RETENTION_DAYS: "90", AUTH_SECRET: "synthetic", DATABASE_URL: "synthetic",
    API_SERVICE_TOKEN: "synthetic", AWS_SECRET_ACCESS_KEY: "synthetic", NODE_OPTIONS: "synthetic",
    TENCENT_MAP_KEY: "synthetic", IP_GEO_WORKER_ENABLED: "true", IP_GEO_TENCENT_TERMS_CONFIRMED: "true" });
  assert.deepEqual(env, { PATH: "/synthetic/bin", IP_GEO_DATABASE_URL: "synthetic", PG_SSL: "true",
    IP_GEO_RETENTION_DAYS: "90", NODE_ENV: "production", IP_GEO_WORKER_ENABLED: "false",
    IP_GEO_TENCENT_TERMS_CONFIRMED: "false" });
});

for (const enabled of [false, true]) test(`startup ${enabled ? "schedules" : "pauses"} without invoking maintenance, SIGTERM exits cleanly`, { timeout: 5000 }, async t => {
  const file = fileURLToPath(new URL("../../deploy/ip-geo-maintenance/scheduler.mjs", import.meta.url));
  const child = spawn(process.execPath, [file], { env: enabled ? {
    IP_GEO_MAINTENANCE_SCHEDULE_ENABLED: "true", IP_GEO_DATABASE_URL: "synthetic-not-a-connection",
  } : {}, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
  let output = "";
  child.stdout.on("data", data => { output += data; });
  const closed = once(child, "close");
  await once(child.stdout, "data");
  await new Promise(resolve => setTimeout(resolve, 100));
  const events = output.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(events.map(event => event.state), [enabled ? "scheduled" : "paused"]);
  if (enabled) assert.ok(Date.parse(events[0].nextRun) > Date.now());
  child.kill("SIGTERM");
  assert.deepEqual(await closed, [0, null]);
});

const enrichEnv = { IP_GEO_JOB_MODE: "enrich", IP_GEO_MAINTENANCE_SCHEDULE_ENABLED: "true",
  IP_GEO_DATABASE_URL: "synthetic-not-a-connection", IP_GEO_WORKER_ENABLED: "true",
  IP_GEO_TENCENT_TERMS_CONFIRMED: "true", TENCENT_MAP_KEY: "synthetic-test-only" };

test("explicit enrichment gates and environment isolation", () => {
  assert.equal(scheduledJob({}).enabled, false);
  assert.equal(scheduledJob({}).command, "ip-geo:maintain");
  assert.throws(() => scheduledJob({ IP_GEO_JOB_MODE: "unknown" }), /Invalid/);
  for (const name of ["IP_GEO_WORKER_ENABLED", "IP_GEO_TENCENT_TERMS_CONFIRMED", "TENCENT_MAP_KEY", "IP_GEO_DATABASE_URL"]) {
    assert.throws(() => scheduledJob({ ...enrichEnv, [name]: "" }));
  }
  assert.throws(() => scheduledJob({ ...enrichEnv, TENCENT_MAP_KEY: "  " }));
  const job = scheduledJob({ ...enrichEnv, AUTH_SECRET: "synthetic", DATABASE_URL: "synthetic",
    NODE_OPTIONS: "synthetic", AWS_SECRET_ACCESS_KEY: "synthetic" });
  assert.equal(job.command, "ip-geo:enrich");
  assert.deepEqual(job.childEnv, { NODE_ENV: "production", IP_GEO_DATABASE_URL: "synthetic-not-a-connection",
    IP_GEO_WORKER_ENABLED: "true", IP_GEO_TENCENT_TERMS_CONFIRMED: "true", TENCENT_MAP_KEY: "synthetic-test-only" });
  const paused = scheduledJob({ ...enrichEnv, IP_GEO_MAINTENANCE_SCHEDULE_ENABLED: "false" });
  assert.equal(paused.enabled, false);
  assert.equal(paused.childEnv.TENCENT_MAP_KEY, undefined);
  assert.equal(paused.childEnv.IP_GEO_WORKER_ENABLED, "false");
});

for (const mode of ["maintain", "enrich"]) test(`${mode} waits for weekly boundary and prevents overlapping runs`, () => {
  let current = new Date("2026-10-18T18:59:00Z");
  const timers = [];
  const calls = [];
  const children = [];
  const scheduler = startScheduler({ ...enrichEnv, IP_GEO_JOB_MODE: mode }, {
    now: () => current, log: () => {},
    setTimeout: (fn, delay) => { const timer = { fn, delay }; timers.push(timer); return timer; },
    clearTimeout: timer => { if (timer) timer.cancelled = true; }, clearInterval: () => {},
    spawn: (...args) => { calls.push(args); const child = new EventEmitter(); children.push(child); return child; },
  });
  assert.equal(calls.length, 0);
  assert.equal(timers[0].delay, 60_000);
  current = new Date("2026-10-18T19:00:00Z");
  timers[0].fn();
  timers[0].fn();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "pnpm");
  assert.deepEqual(calls[0][1], [`ip-geo:${mode}`]);
  assert.equal(calls[0][2].env.TENCENT_MAP_KEY, mode === "enrich" ? "synthetic-test-only" : undefined);
  assert.equal(timers.length, 2); // boundary plus task timeout, no overlapping schedule
  children[0].emit("close", 0, null);
  assert.equal(timers[1].cancelled, true);
  assert.equal(timers[2].delay, 7 * 24 * 60 * 60_000);
  scheduler.stop();
  timers[2].fn();
  assert.equal(calls.length, 1);
});

test("selected enrich mode remains paused without an explicit schedule enable", () => {
  const events = [];
  const scheduler = startScheduler({ IP_GEO_JOB_MODE: "enrich" }, {
    log: state => events.push(state), setInterval: () => 1, clearInterval: () => {}, clearTimeout: () => {},
    spawn: () => assert.fail("paused mode must not spawn"),
    setTimeout: () => assert.fail("paused mode must not schedule"),
  });
  assert.deepEqual(events, ["paused"]);
  scheduler.stop();
});
