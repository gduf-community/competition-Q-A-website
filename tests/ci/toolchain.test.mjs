import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const read = file => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8").replaceAll("\r\n", "\n").trim();
const pkg = JSON.parse(read("package.json"));
const workflow = read(".github/workflows/ci.yml");

test("development, frozen installation and CI use one exact toolchain", () => {
  assert.equal(pkg.engines.node, read(".node-version"));
  assert.equal(pkg.packageManager, "pnpm@10.34.5");
  assert.match(read(".npmrc"), /^engine-strict=true$/m);
  assert.equal(fs.existsSync(new URL("../../package-lock.json", import.meta.url)), false);
  assert.match(workflow, /node-version-file: \.node-version/);
  const versions = [...workflow.matchAll(/version: "(\d+\.\d+\.\d+)"/g)].map(match => match[1]);
  assert.ok(versions.length > 0);
  assert.ok(versions.every(version => `pnpm@${version}` === pkg.packageManager));
  assert.equal((workflow.match(/run: pnpm install --frozen-lockfile/g) ?? []).length, versions.length);
});

test("local CI requires every phase and preserves the permission regression", () => {
  assert.equal(pkg.scripts.ci, "pnpm run lint && pnpm run typecheck && pnpm test && pnpm run build");
  assert.equal(pkg.scripts.build, "node scripts/build-api.mjs");
  assert.equal(pkg.scripts.start, "node scripts/start-api.mjs");
  assert.equal(pkg.scripts["build:api"], "pnpm build");
  assert.equal(pkg.scripts["start:api"], "pnpm start");
  assert.doesNotMatch(pkg.scripts.start, /migrat|next start/);
  assert.match(pkg.scripts.test, /^pnpm run test:permissions && /);
  assert.doesNotMatch(pkg.scripts.ci + pkg.scripts.test, /--if-present|\|\|/);
  for (const phase of ["lint", "typecheck", "test", "build"]) assert.match(workflow, new RegExp(`run: pnpm ${phase === "test" ? "test" : `run ${phase}`}\\b`));
  assert.doesNotMatch(workflow, /run:.*(?:pnpm (?:run )?start|seed|db:push)/);
});

test("API CI only runs after approved review or manual dispatch, without CD", () => {
  const trigger = workflow.split("\npermissions:")[0];
  assert.match(trigger, /workflow_dispatch:/);
  assert.match(trigger, /base_sha:/);
  assert.match(trigger, /pull_request_review:/);
  assert.match(trigger, /types: \[submitted\]/);
  assert.doesNotMatch(trigger, /^  (?:pull_request|push|pull_request_target|workflow_run):/m);
  assert.ok(workflow.includes("REVIEW_SHA: ${{ github.event.review.commit_id }}"));
  assert.ok(workflow.includes("process.env.REVIEW_SHA !== process.env.EVENT_HEAD"));
  assert.ok(workflow.includes("pr.head.sha !== process.env.REVIEW_SHA"));
  assert.ok(workflow.includes("pr.base.sha !== process.env.EVENT_BASE"));
  assert.ok(workflow.includes("name: Publish reviewed commit status"));
  assert.doesNotMatch(trigger, /pull_request_target|workflow_run|deploy:/);
  const required = workflow.split("\n  required:\n")[1];
  for (const job of ["plan", "modules", "quality", "build", "database", "security-inheritance", "dependency-audit", "secret-scanning", "sast"]) {
    assert.match(required, new RegExp(`needs\\.${job}\\.result`));
    assert.ok(required.includes(`"${'${'}${job.toUpperCase().replaceAll("-", "_")}_RESULT}" != "success"`));
  }
  assert.match(required, /exit 1/);
  assert.match(workflow, /persist-credentials: false/);
  assert.doesNotMatch(workflow, /promote:|contents: write|inputs\.deploy|secrets\./);
});
