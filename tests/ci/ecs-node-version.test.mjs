import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

function runWithPreviousNode(entry, env = {}) {
  // Change only the reported version in a fresh process. Keep real CLI guards active.
  return spawnSync(process.execPath, ["--input-type=module", "--eval",
    'Object.defineProperty(process, "version", { value: "v22.23.3" }); await import(process.argv[1]);',
    entry], { encoding: "utf8", env });
}

test("offline build rejects the previous Node before invoking build tools", () => {
  const result = runWithPreviousNode("./scripts/release-ecs.mjs", { PATH: "" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Build on Linux with Node\.js 22\.23\.5/);
});

test("API launcher rejects the previous Node before starting the server", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "api-launcher-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync("deploy/ecs/start-runtime.mjs", path.join(dir, "ecs-start.mjs"));
  cpSync("scripts/api-runtime-env.mjs", path.join(dir, "api-runtime-env.mjs"));
  const origin = "http://127.0.0.1:13000";
  const result = runWithPreviousNode(pathToFileURL(path.join(dir, "ecs-start.mjs")).href, {
    API_SERVICE_TOKEN: "a".repeat(64), AUTH_SECRET: "a".repeat(32),
    DATABASE_URL: "postgres://localhost/synthetic_test",
    WEB_TRUSTED_ORIGIN: origin, AUTH_URL: origin, NEXT_PUBLIC_APP_URL: origin,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Runtime requires Node\.js 22\.23\.5/);
});

test("offline release contracts reject invalid artifacts and exercise gated transitions", () => {
  const suites = ["release-plan", "isolation", "offline-flow", "execution-contract",
    "first-update-contract", "production-adapters"];
  const result = spawnSync(process.execPath, ["--test", ...suites.map(name =>
    "deploy/release/" + name + ".test.mjs")], {
    encoding: "utf8", env: { PATH: process.env.PATH }, timeout: 120000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
