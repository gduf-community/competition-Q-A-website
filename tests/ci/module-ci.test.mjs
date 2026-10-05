import assert from "node:assert/strict";
import { test } from "node:test";
import { affectedModules, boundaryError, checkModules, ownerOf, changedFiles, validateManifest, reverseSourceImports, sourceSnapshot, planModules } from "../../scripts/module-ci.mjs";
import { edges } from "../../scripts/source-imports.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const manifest = JSON.parse(fs.readFileSync(new URL("../../.github/ci/modules.json", import.meta.url), "utf8"));
const all = Object.keys(manifest.modules).sort();

test("module manifest accounts for every current unit and integration test", () => {
  validateManifest(process.cwd(), manifest);
  assert.equal(ownerOf("src/components/competitions/application-form.tsx", manifest), "registrations");
  assert.equal(ownerOf("src/app/competitions/[id]/questions/page.tsx", manifest), "questions");
  assert.equal(ownerOf("src/components/marketing/home-club-preview.tsx", manifest), "clubs");
});
test("common security, contracts, migrations, lock and unknown paths select all modules", () => {
  for (const file of ["src/lib/security/header-policy.ts", "src/lib/contracts/applications.ts", "src/lib/db/migrations/new.sql", "pnpm-lock.yaml", ".github/workflows/ci.yml", "new-config.json", "src/lib/new-common-helper.ts"]) {
    assert.deepEqual(affectedModules([file], manifest).modules, all, file);
  }
});
test("notice queries include actual consumers after homepage stops reading notices", () => {
  const imports = reverseSourceImports([sourceSnapshot(process.cwd())]);
  const result = affectedModules(["src/server/repositories/notice-repository.ts"], manifest, imports);
  assert.ok(result.modules.includes("notices"));
  assert.ok(result.modules.includes("analytics"));
  assert.ok(!result.modules.includes("portal"));
  assert.ok(!imports.get("src/server/repositories/notice-repository.ts")?.has("src/server/repositories/homepage-repository.ts"));
  assert.ok(!result.modules.includes("questions"));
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
    assert.match(boundaryError("src/actions/questions.ts", edge, "src/server/services/competition-status-service.ts", manifest), /private competitions/);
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
  const consumer = "src/server/services/admin-sql-console.ts";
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
        const source = `export const read = async () => (await ${call}(${quote}../repositories/application-repository${quote})).submitApplication;`;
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
  const consumer = "src/server/services/admin-sql-console.ts";
  const target = "src/server/repositories/application-repository.ts";
  for (const call of ["import", "require"]) {
    for (const quote of ['"', "`"]) {
      const source = `export const value = ${call}(${quote}../repositories/application-repository${quote});`;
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
  for (const names of [["submitApplication"], ["*"], []]) assert.match(boundaryError("src/server/services/admin-sql-console.ts", { names }, target, manifest), /non-public/);
  assert.match(boundaryError("src/server/services/admin-sql-console.ts", { names: ["createAccessLog"] }, "src/server/repositories/security-situation-repository.ts", manifest), /infrastructure exception/);
});
