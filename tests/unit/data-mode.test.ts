import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { isDemoDataEnabled, assertDatabaseUrl } from "@/lib/db/config";
import { countPublicCompetitions, listCompetitions, listPublicCompetitionSummaries } from "@/server/repositories/competition-repository";
import { competitions } from "@/lib/mock-data";
import { getPublicProfile } from "@/server/repositories/profile-repository";

test("featured demo competitions use recent dates before titles and exclude expired rows before pagination", async t => {
  const names = ["APP_DATA_MODE", "NODE_ENV"];
  const previous = names.map(name => process.env[name]);
  const original = [...competitions];
  t.after(() => {
    competitions.splice(0, competitions.length, ...original);
    names.forEach((name, index) => { if (previous[index] === undefined) delete process.env[name]; else process.env[name] = previous[index]; });
  });
  Object.assign(process.env, { APP_DATA_MODE: "demo", NODE_ENV: "test" });
  const now = new Date("2026-10-17T04:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const base = { ...original[0], status: "registration_open" as const,
    registrationStartAt: "2026-10-01T00:00:00Z", registrationEndAt: "2026-11-01T00:00:00Z",
    eventStartAt: "2026-11-02T00:00:00Z", eventEndAt: "2026-11-30T00:00:00Z" };
  competitions.splice(0, competitions.length,
    ...Array.from({ length: 7 }, (_, index) => ({ ...base, id: `expired-${index}`, title: `A-${index}`,
      registrationStartAt: "2026-10-16T00:00:00Z", registrationEndAt: now.toISOString() })),
    { ...base, id: "old", title: "阿比赛" },
    { ...base, id: "new", title: "中比赛", registrationStartAt: "2026-10-15T00:00:00Z" },
    { ...base, id: "later-event", title: "周比赛", registrationStartAt: "2026-10-15T00:00:00Z", eventStartAt: "2026-11-03T00:00:00Z" },
    { ...base, id: "no-start", title: "安比赛", registrationStartAt: null },
    { ...base, id: "in-progress", status: "in_progress", registrationEndAt: "2026-10-01T00:00:00Z" },
    { ...base, id: "event-expired", eventEndAt: now.toISOString() },
    { ...base, id: "upcoming-expired", status: "upcoming", registrationEndAt: now.toISOString() },
    { ...base, id: "finished", status: "finished" },
    { ...base, id: "draft", status: "draft" },
    { ...base, id: "archived", status: "archived" },
  );
  assert.deepEqual((await listPublicCompetitionSummaries({ sort: "featured", limit: 3 })).map(row => row.id),
    ["later-event", "new", "old"]);
  assert.deepEqual((await listPublicCompetitionSummaries({ sort: "featured", limit: 3, offset: 3 })).map(row => row.id),
    ["no-start", "in-progress"]);
  assert.equal(await countPublicCompetitions({ sort: "featured" }), 5);
  assert.equal(await countPublicCompetitions(), 15);
  assert.ok((await listPublicCompetitionSummaries({ limit: 100 })).some(row => row.id === "event-expired"));
});

test("API startup without database credentials preserves detached health startup and denies database access", () => {
  for (const url of [undefined, "malformed"]) {
    const script = `(async () => {
      const assert = require('node:assert/strict');
      await require('./src/instrumentation.ts').register();
      assert.equal(require('./src/lib/db/pool-metrics.ts').getDatabasePoolMetrics(), null);
      assert.equal(globalThis.__competitionPool, undefined);
      const { getDb } = require('./src/lib/db/client.ts');
      assert.throws(() => getDb(), /数据库未配置|格式不合法/);
    })().catch(error => { console.error(error); process.exitCode = 1; });`;
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production", NEXT_RUNTIME: "nodejs", APP_DATA_MODE: "database" };
    for (const key of ["DATABASE_URL", "PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD"]) delete env[key];
    if (url) env.DATABASE_URL = url;
    const result = spawnSync(process.execPath, ["--import", "tsx", "-e", script], {
      windowsHide: true, encoding: "utf8", timeout: 20_000, env,
    });
    assert.equal(result.status, 0, result.stderr);
  }
});

test("demo authentication ignores valid DATABASE_URL and PG parts without creating a Pool", () => {
  for (const configuration of [
    { DATABASE_URL: "postgresql://synthetic:synthetic@127.0.0.1:1/demo_test" },
    { DATABASE_URL: "", PGHOST: "127.0.0.1", PGPORT: "1", PGDATABASE: "demo_test", PGUSER: "synthetic", PGPASSWORD: "synthetic" },
  ]) {
    const result = spawnSync(process.execPath, ["--import", "tsx", "-e", `(async () => {
      const assert = require('node:assert/strict');
      process.env.NEXT_RUNTIME = 'nodejs';
      await require('./src/instrumentation.ts').register();
      assert.equal(require('./src/lib/db/pool-metrics.ts').getDatabasePoolMetrics(), null);
      require('./src/lib/auth/auth.ts');
      const { getSessionUser } = require('./src/lib/auth/session.ts');
      const { resolveCurrentSessionUser } = require('./src/lib/auth/operator-session.ts');
      assert.equal(await resolveCurrentSessionUser('00000000-0000-0000-0000-000000000001'), undefined);
      assert.equal((await getSessionUser()).source, 'anonymous');
      assert.equal(globalThis.__competitionPool, undefined);
      assert.equal(globalThis.__competitionDb, undefined);
    })().catch(error => { console.error(error); process.exitCode = 1; });`], {
      windowsHide: true, encoding: "utf8", timeout: 20_000,
      env: { ...process.env, ...configuration, NODE_ENV: "test", APP_DATA_MODE: "demo", AUTH_SECRET: "synthetic-demo-test-secret-32-characters", MVP_ALLOW_ENV_SESSION_FALLBACK: "false" },
    });
    assert.equal(result.status, 0, result.stderr);
  }
});

test("only explicit local demo mode may return fixtures; production and broken configuration fail closed", async t => {
  const names = ["APP_DATA_MODE", "NODE_ENV", "DATABASE_URL", "PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD"];
  const previous = names.map(name => process.env[name]);
  t.after(() => names.forEach((name, index) => { if (previous[index] === undefined) delete process.env[name]; else process.env[name] = previous[index]; }));
  names.forEach(name => { delete process.env[name]; });
  Object.assign(process.env, { NODE_ENV: "production" });
  assert.equal(isDemoDataEnabled(), false);
  await assert.rejects(listCompetitions(), /数据库未配置/);
  process.env.DATABASE_URL = "malformed";
  await assert.rejects(listCompetitions(), /格式不合法/);
  process.env.APP_DATA_MODE = "demo";
  await assert.rejects(listCompetitions(), /生产运行禁止/);
  Object.assign(process.env, { NODE_ENV: "test" });
  assert.ok((await listCompetitions()).length > 0);
  assert.throws(assertDatabaseUrl, /演示模式禁止/);
  process.env.APP_DATA_MODE = "database";
  assert.equal(await getPublicProfile("mock-user-id"), null);
  process.env.APP_DATA_MODE = "unknown";
  assert.throws(isDemoDataEnabled, /APP_DATA_MODE/);
});

test("registration demo adapter is explicit and cannot bypass the formal data mode", async t => {
  const { queryDemoApplications } = await import("@/server/repositories/application-demo");
  const { listApplicationsWithFilters } = await import("@/server/repositories/application-repository");
  const names = ["APP_DATA_MODE", "NODE_ENV"];
  const previous = names.map(name => process.env[name]);
  t.after(() => names.forEach((name, index) => { if (previous[index] === undefined) delete process.env[name]; else process.env[name] = previous[index]; }));
  Object.assign(process.env, { NODE_ENV: "test", APP_DATA_MODE: "demo" });
  const rows = queryDemoApplications();
  assert.ok(rows.length > 0);
  const filters = { competitionId: rows[0].competitionId, allowedCompetitionIds: [rows[0].competitionId] };
  assert.deepEqual(await listApplicationsWithFilters(filters), queryDemoApplications(filters));
  assert.deepEqual(queryDemoApplications({ allowedCompetitionIds: [] }), []);
  assert.deepEqual(queryDemoApplications({ applicantUserId: "formal-user" }), []);
  process.env.APP_DATA_MODE = "database";
  assert.throws(() => queryDemoApplications(), /仅允许显式/);
  Object.assign(process.env, { NODE_ENV: "production", APP_DATA_MODE: "demo" });
  assert.throws(() => queryDemoApplications(), /生产运行禁止/);
});

test("a disconnected formal database never produces successful demo registrations", () => {
  const result = spawnSync(process.execPath, ["--import", "tsx", "-e", `(async () => {
    const assert = require('node:assert/strict');
    const { listApplications } = require('./src/server/repositories/application-repository.ts');
    await assert.rejects(listApplications());
    assert.ok(globalThis.__competitionPool);
    await globalThis.__competitionPool.end();
  })().catch(error => { console.error(error); process.exitCode = 1; });`], {
    windowsHide: true, encoding: "utf8", timeout: 10_000,
    env: { ...process.env, NODE_ENV: "test", APP_DATA_MODE: "database", DATABASE_URL: "postgresql://synthetic:synthetic@127.0.0.1:1/disconnected_test", PG_CONNECTION_TIMEOUT_MS: "200", PG_SSL: "false" },
  });
  assert.equal(result.status, 0, result.stderr);
});
