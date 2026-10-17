import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { nextMaintenanceAt, maintenanceEnvironment } from "../../deploy/ip-geo-maintenance/scheduler.mjs";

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
