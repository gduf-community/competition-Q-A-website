import assert from "node:assert/strict";
import { test } from "node:test";
import { isDemoDataEnabled, assertDatabaseUrl } from "@/lib/db/config";
import { listCompetitions } from "@/server/repositories/competition-repository";
import { getPublicProfile } from "@/server/repositories/profile-repository";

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
