import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { isDemoDataEnabled, assertDatabaseUrl } from "@/lib/db/config";
import { listCompetitions, listPublicCompetitionSummaries, countPublicCompetitions } from "@/server/repositories/competition-repository";
import { PUBLIC_COMPETITION_SUMMARY_FIELDS } from "@/lib/contracts/public-portal";
import { getPublicProfile } from "@/server/repositories/profile-repository";

test("demo authentication ignores valid DATABASE_URL and PG parts without creating a Pool", () => {
  for (const configuration of [
    { DATABASE_URL: "postgresql://synthetic:synthetic@127.0.0.1:1/demo_test" },
    { DATABASE_URL: "", PGHOST: "127.0.0.1", PGPORT: "1", PGDATABASE: "demo_test", PGUSER: "synthetic", PGPASSWORD: "synthetic" },
  ]) {
    const result = spawnSync(process.execPath, ["--import", "tsx", "-e", `(async () => {
      const assert = require('node:assert/strict');
      require('./src/lib/auth/auth.ts');
      const { resolveCurrentSessionUser, getSessionUser } = require('./src/lib/auth/session.ts');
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
  const summaries = await listPublicCompetitionSummaries({ limit: 1 });
  assert.equal(summaries.length, 1);
  assert.deepEqual(Object.keys(summaries[0]).sort(), [...PUBLIC_COMPETITION_SUMMARY_FIELDS].sort());
  assert.equal(await countPublicCompetitions({ status: "draft" }), 0);
  assert.equal(await countPublicCompetitions({ status: "archived" }), 0);
  assert.deepEqual(await listPublicCompetitionSummaries({ keyword: "不存在的合成比赛" }), []);
  await assert.rejects(listPublicCompetitionSummaries({ limit: -1 }), /pagination/);
  assert.throws(assertDatabaseUrl, /演示模式禁止/);
  process.env.APP_DATA_MODE = "database";
  assert.equal(await getPublicProfile("mock-user-id"), null);
  process.env.APP_DATA_MODE = "unknown";
  assert.throws(isDemoDataEnabled, /APP_DATA_MODE/);
});
