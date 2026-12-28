import assert from "node:assert/strict";
import { test } from "node:test";
import { affectedModules, boundaryError, checkModules, ownerOf, changedFiles, validateManifest, reverseSourceImports, sourceSnapshot, planModules, moduleDependencies, addedCyclicDependencies, main } from "../../scripts/module-ci.mjs";
import { edges } from "../../scripts/source-imports.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const manifest = JSON.parse(fs.readFileSync(new URL("../../.github/ci/modules.json", import.meta.url), "utf8"));
const all = Object.keys(manifest.modules).sort();

test("new dependencies cannot close a module cycle even when both modules already belong to the same SCC", () => {
  const fixture = { modules: Object.fromEntries(["a", "b", "c", "d"].map(name => [name, { paths: [`src/${name}/`] }])) };
  const snapshot = new Map([
    ["src/a/index.ts", 'export { b } from "../b"; export const a = 1;'],
    ["src/b/index.ts", 'import type { C } from "../c"; export const b = 1;'],
    ["src/c/index.ts", 'import { a } from "../a"; export type C = typeof a;'],
    ["src/d/index.ts", "export const d = 1;"],
  ]);
  const base = moduleDependencies(snapshot, fixture);
  assert.deepEqual(addedCyclicDependencies(base, base), []);
  const head = new Map(snapshot);
  head.set("src/a/index.ts", snapshot.get("src/a/index.ts") + ' export type { C } from "../c";');
  assert.deepEqual(addedCyclicDependencies(base, moduleDependencies(head, fixture)), ["a -> c"]);
  head.set("src/d/index.ts", 'const c = import("../c"); export const d = c;');
  assert.deepEqual(addedCyclicDependencies(base, moduleDependencies(head, fixture)), ["a -> c"]);
});

test("removing cyclic dependencies and adding acyclic consumers is allowed", () => {
  assert.deepEqual(addedCyclicDependencies(["a -> b", "b -> a"], ["a -> b", "c -> a"]), []);
  assert.deepEqual(addedCyclicDependencies(["a -> b"], ["a -> b", "b -> a"]), ["b -> a"]);
});

test("CI module checks compare against the planned base with full Git history", () => {
  const workflow = fs.readFileSync(".github/workflows/ci.yml", "utf8");
  const quality = workflow.split("  quality:")[1].split("  build:")[0];
  assert.match(quality, /fetch-depth: 0/);
  assert.match(quality, /CI_BASE_SHA: \$\{\{ needs\.plan\.outputs\.base_sha \}\}/);
  assert.match(quality, /CI_HEAD_SHA: \$\{\{ needs\.plan\.outputs\.head_sha \}\}/);
  assert.match(quality, /run: pnpm run ci:plan/);
  assert.doesNotMatch(workflow, /run: pnpm run test:modules/);
});

test("full CI lints the source tree and runs every module-owned test", () => {
  const { scripts } = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.match(scripts.lint, /^eslint \. && /);
  assert.match(scripts.test, /&& node --import tsx --test tests\/unit\/\*\.test\.ts && pnpm run test:ci$/);
  assert.equal(scripts["test:ci"], "node --test tests/ci/*.test.mjs");
  for (const { unitTests } of Object.values(manifest.modules)) {
    for (const file of unitTests) {
      assert.match(file, /^tests\/(unit\/[^/]+\.test\.ts|ci\/[^/]+\.test\.mjs)$/, `Not covered by pnpm test: ${file}`);
    }
  }
});

test("the real module command rejects a new cycle even when the candidate manifest permits it", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "competition-ci-cycle-"));
  const git = args => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
  const previous = process.env.CI_BASE_SHA;
  try {
    git(["init"]);
    for (const directory of [".github/ci", "tests", "src/core", "src/a"]) fs.mkdirSync(path.join(root, directory), { recursive: true });
    const fixture = { version: 1, globalPaths: [], globalTests: [], modules: {
      core: { paths: ["src/core/"], publicPaths: ["src/core/"], dependsOn: [], unitTests: [] },
      a: { paths: ["src/a/"], publicPaths: ["src/a/"], dependsOn: ["core"], unitTests: [] },
    } };
    fs.writeFileSync(path.join(root, ".github/ci/modules.json"), JSON.stringify(fixture));
    fs.writeFileSync(path.join(root, "src/core/index.ts"), "export const value = 1;");
    fs.writeFileSync(path.join(root, "src/a/index.ts"), 'export { value } from "../core";');
    git(["add", "."]);
    git(["-c", "user.name=CI", "-c", "user.email=ci@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=NUL", "commit", "-m", "fixture"]);
    process.env.CI_BASE_SHA = git(["rev-parse", "HEAD"]);
    fixture.modules.core.dependsOn.push("a");
    fs.writeFileSync(path.join(root, ".github/ci/modules.json"), JSON.stringify(fixture));
    fs.writeFileSync(path.join(root, "src/core/index.ts"), 'export { value } from "../a";');
    assert.deepEqual(checkModules(root, fixture).errors, [], "candidate allow-list alone accepts the cycle");
    await assert.rejects(main(["check"], root), /New cyclic module dependency: core -> a/);
  } finally {
    if (previous === undefined) delete process.env.CI_BASE_SHA; else process.env.CI_BASE_SHA = previous;
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("competition-ci-cycle-")) throw new Error("Unexpected fixture cleanup target");
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("module manifest accounts for every current unit and integration test", () => {
  validateManifest(process.cwd(), manifest);
  assert.equal(ownerOf("src/app/api/applications/route.ts", manifest), "registrations");
  assert.equal(ownerOf("src/app/api/questions/commands/route.ts", manifest), "questions");
  assert.equal(ownerOf("src/app/api/clubs/[slug]/route.ts", manifest), "clubs");
});
test("common security, contracts, migrations, lock and unknown paths select all modules", () => {
  for (const file of ["src/lib/security/header-policy.ts", "src/lib/contracts/applications.ts", "src/lib/db/migrations/new.sql", "pnpm-lock.yaml", ".github/workflows/ci.yml", "new-config.json", "src/lib/new-common-helper.ts"]) {
    assert.deepEqual(affectedModules([file], manifest).modules, all, file);
  }
});
test("notice queries exclude dashboard and analytics after their aggregate read-model split", () => {
  const result = affectedModules(["src/server/repositories/notice-repository.ts"], manifest, reverseSourceImports([sourceSnapshot(process.cwd())]));
  assert.ok(result.modules.includes("notices"));
  assert.ok(!result.modules.includes("analytics"));
  assert.ok(!result.modules.includes("portal"));
  assert.ok(!result.modules.includes("questions"));
  const aggregates = affectedModules(["src/server/repositories/observability-repository.ts"], manifest, reverseSourceImports([sourceSnapshot(process.cwd())]));
  assert.ok(aggregates.modules.includes("analytics"));
});
test("dependencies propagate transitively and cycles terminate", () => {
  const fixture = { globalPaths: [], modules: {
    core: { paths: ["src/core/"], dependsOn: [] },
    a: { paths: ["src/a/"], dependsOn: ["b"] },
    b: { paths: ["src/b/"], dependsOn: ["a"] },
    c: { paths: ["src/c/"], dependsOn: ["b"] },
  } };
  assert.deepEqual(affectedModules(["src/a/deleted.ts", "src/b/renamed.ts"], fixture).modules, ["a", "b", "c"]);
});
test("empty, unavailable and invalid Git ranges conservatively select everything", () => {
  assert.deepEqual(affectedModules([], manifest).modules, all);
  assert.deepEqual(changedFiles(process.cwd(), "0".repeat(40), "a".repeat(40)), []);
  assert.deepEqual(changedFiles(process.cwd(), "--output=bad", "a".repeat(40)), []);
  assert.deepEqual(changedFiles(process.cwd(), "f".repeat(40), "a".repeat(40)), []);
});
test("type imports, re-exports and literal dynamic imports cannot cross private module boundaries", () => {
  for (const source of ['import type { Row } from "./internal";', 'export { value } from "./internal";', 'const value = import("./internal");', 'const value = require("./internal");', 'const value = import(`./internal`);', 'const value = require(`./internal`);']) {
    const edge = edges("fixture.ts", source).imports[0];
    assert.match(boundaryError("src/app/api/questions/commands/route.ts", edge, "src/server/services/competition-status-service.ts", manifest), /private competitions/);
  }
});
test("static template imports match quoted imports without treating interpolation as static", () => {
  for (const call of ["import", "require"]) {
    const quoted = edges("fixture.ts", `\nconst value = ${call}("./internal");`).imports;
    assert.equal(quoted.length, 1);
    assert.equal(quoted[0].line, 2);
    assert.deepEqual(edges("fixture.ts", `\nconst value = ${call}(\`./internal\`);`).imports, quoted);
    assert.deepEqual(edges("fixture.ts", `const name = "internal"; const value = ${call}(\`./\${name}\`);`).imports, []);
  }
});
test("static dynamic imports enforce public module symbols", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "competition-ci-literals-"));
  const consumer = "src/lib/admin/analytics-types.ts";
  const target = "src/server/repositories/application-repository.ts";
  const targetSource = "export const submitApplication = () => {};";
  // Keep production module paths, dependencies and public symbols; this fixture has no owned tests.
  const fixtureManifest = structuredClone(manifest);
  fixtureManifest.globalTests = [];
  for (const moduleConfig of Object.values(fixtureManifest.modules)) moduleConfig.unitTests = [];
  try {
    fs.mkdirSync(path.join(root, "tests"));
    for (const file of [consumer, target]) fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, target), targetSource);
    for (const call of ["import", "require"]) {
      for (const quote of ['"', "`"]) {
        const source = `export const read = async () => (await ${call}(${quote}../../server/repositories/application-repository${quote})).submitApplication;`;
        fs.writeFileSync(path.join(root, consumer), source);
        const errors = checkModules(root, fixtureManifest).errors;
        assert.equal(errors.length, 1, source);
        assert.match(errors[0], /analytics imports non-public symbols from registrations/);
      }
    }
  } finally {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("competition-ci-literals-")) throw new Error("Unexpected fixture cleanup target");
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test("static dynamic imports include affected consumers from both base and head graphs", () => {
  const consumer = "src/lib/admin/analytics-types.ts";
  const target = "src/server/repositories/application-repository.ts";
  for (const call of ["import", "require"]) {
    for (const quote of ['"', "`"]) {
      const source = `export const value = ${call}(${quote}../../server/repositories/application-repository${quote});`;
      const withoutConsumer = new Map([[target, "export const value = 1;"]]);
      const withConsumer = new Map([...withoutConsumer, [consumer, source]]);
      for (const snapshots of [[withConsumer, withoutConsumer], [withoutConsumer, withConsumer]]) {
        const reverse = reverseSourceImports(snapshots);
        assert.ok(reverse.get(target)?.has(consumer), source);
        assert.deepEqual(affectedModules([target], manifest, reverse).modules, ["analytics", "registrations"]);
      }
    }
  }
});
test("undeclared module dependencies fail even for a public contract", () => {
  assert.match(boundaryError("src/components/clubs/view.tsx", { names: ["Question"] }, "src/server/repositories/question-repository.ts", manifest), /declare dependency/);
});
test("ownership ambiguity is rejected rather than silently selecting one module", () => {
  assert.throws(() => ownerOf("src/foo.ts", { modules: { a: { paths: ["src/"] }, b: { paths: ["src/"] } } }), /Ambiguous/);
});

test("source graphs preserve removed consumers across rename and dependency deletion", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "competition-ci-history-"));
  const git = args => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
  const commit = () => { git(["add", "."]); git(["-c", "user.name=CI", "-c", "user.email=ci@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=NUL", "commit", "-m", "fixture"]); return git(["rev-parse", "HEAD"]); };
  try {
    git(["init"]);
    fs.mkdirSync(path.join(root, "src/server/services"), { recursive: true });
    fs.writeFileSync(path.join(root, "src/server/services/competition-old.ts"), "export const value = 1;");
    fs.writeFileSync(path.join(root, "src/server/services/question-service.ts"), 'export { value } from "./competition-old";');
    const base = commit();
    fs.renameSync(path.join(root, "src/server/services/competition-old.ts"), path.join(root, "src/server/services/competition-new.ts"));
    fs.writeFileSync(path.join(root, "src/server/services/question-service.ts"), "export const value = 2;");
    const head = commit();
    assert.deepEqual(changedFiles(root, base, head).sort(), ["src/server/services/competition-new.ts", "src/server/services/competition-old.ts", "src/server/services/question-service.ts"]);
    const consumers = reverseSourceImports([sourceSnapshot(root, base), sourceSnapshot(root)]);
    assert.ok(consumers.get("src/server/services/competition-old.ts").has("src/server/services/question-service.ts"));
    assert.deepEqual(planModules(root, manifest, base, head).modules, ["competitions", "questions"]);
  } finally {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("competition-ci-history-")) throw new Error("Unexpected fixture cleanup target");
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test("cross-module repository writes and broad namespace imports are rejected", () => {
  const target = "src/server/repositories/application-repository.ts";
  for (const names of [["submitApplication"], ["*"], []]) assert.match(boundaryError("src/lib/admin/analytics-types.ts", { names }, target, manifest), /non-public/);
  assert.match(boundaryError("src/lib/admin/analytics-types.ts", { names: ["createAccessLog"] }, "src/server/repositories/security-situation-repository.ts", manifest), /infrastructure exception/);
});
