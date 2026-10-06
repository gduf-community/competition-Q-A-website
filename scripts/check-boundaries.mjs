import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { builtinModules } from "node:module";
import { walk, edges, resolve } from "./source-imports.mjs";

const root = path.resolve(process.argv[2] ?? "src");
const builtins = new Set(builtinModules.map(name => name.replace(/^node:/, "")));
function relative(file) { return path.relative(root, file).replaceAll(path.sep, "/"); }
function forbidden(value, target) {
  return value === "server-only" || builtins.has(value.replace(/^node:/, "")) ||
    /^(server\/|lib\/db\/|lib\/server\/|lib\/auth\/(auth|session)\.ts$)/.test(target ?? "");
}

// Guard the checker against aliases, relative imports, re-exports and dynamic imports.
assert.equal(edges("fixture.ts", '"use client"; import type { X } from "@/server/x";').imports[0].typeOnly, true);
assert.equal(edges("fixture.ts", 'export { X } from "./x"; const x = import("node:fs");').imports.length, 2);
assert.equal(forbidden("node:fs", null), true);
assert.equal(forbidden("./client", "lib/db/client.ts"), true);
assert.equal(edges("fixture.ts", 'import { data, type Row } from "./mock";').imports[0].hasTypes, true);
assert.deepEqual(edges("fixture.ts", 'import { storeRichTextContent as save } from "./storage";').imports[0].names, ["storeRichTextContent"]);

const modules = new Map(walk(root).map(file => [file, edges(file, fs.readFileSync(file, "utf8"))]));
const errors = new Set();
const fail = (file, edge, reason) => errors.add(`${relative(file)}:${edge.line} ${reason}: ${edge.value}`);
for (const [file, module] of modules) {
  const name = relative(file);
  for (const edge of module.imports) {
    const target = resolve(root, file, edge.value), targetName = target ? relative(target) : null;
    if (name.startsWith("server/") && targetName?.startsWith("components/")) fail(file, edge, "server implementation must not import UI components");
    if (name.startsWith("server/repositories/") && targetName?.startsWith("server/services/")) fail(file, edge, "repository must not import upper service");
    if (name.startsWith("server/repositories/") && targetName?.startsWith("lib/storage/") && !edge.typeOnly) {
      const allowed = targetName === "lib/storage/public-url.ts" ||
        (targetName === "lib/storage/rich-text.ts" && edge.names.length > 0 && edge.names.every(item => ["resolveRichTextContent", "StoredRichTextContent"].includes(item)));
      if (!allowed) fail(file, edge, "repository must not write objects; prepare content in its service");
    }
    if (name.startsWith("server/errors/") && (edge.value.startsWith("next/") || targetName?.startsWith("app/"))) fail(file, edge, "domain errors must not depend on HTTP adapters");
    if ((name.startsWith("lib/contracts/") || name === "lib/types.ts") && forbidden(edge.value, targetName)) fail(file, edge, "shared contract must stay independent of server implementation");
    if (["lib/security/header-policy.ts", "lib/registration-policy.ts"].includes(name) &&
        (forbidden(edge.value, targetName) || edge.value === "next/server" || targetName?.startsWith("lib/storage/"))) fail(file, edge, "pure policy must not import runtime I/O");
    if (edge.hasTypes && targetName === "lib/mock-data.ts") fail(file, edge, "business types belong to lib/types");
  }
}
// Check transitive dependencies too: a shared helper must not hide I/O behind an extra import.
const pureVisited = new Set();
function visitPure(file) {
  if (pureVisited.has(file)) return;
  pureVisited.add(file);
  for (const edge of modules.get(file)?.imports ?? []) {
    const target = resolve(root, file, edge.value), name = target ? relative(target) : null;
    if (forbidden(edge.value, name) || edge.value.startsWith("next/") || /^(app\/|actions\/|lib\/storage\/)/.test(name ?? "")) {
      fail(file, edge, "policy and contract graph must remain independent of runtime I/O");
    } else if (target) visitPure(target);
  }
}
for (const file of modules.keys()) {
  const name = relative(file);
  if (name.startsWith("lib/contracts/") || ["lib/types.ts", "lib/security/header-policy.ts", "lib/registration-policy.ts"].includes(name)) visitPure(file);
}
const visited = new Set();
function visitClient(file) {
  if (visited.has(file)) return;
  visited.add(file);
  for (const edge of modules.get(file)?.imports ?? []) {
    const target = resolve(root, file, edge.value), targetName = target ? relative(target) : null;
    if (forbidden(edge.value, targetName)) fail(file, edge, "client graph must use contracts instead of server implementation");
    // Next's explicit Server Action boundary is allowed only in src/actions with use server.
    if (targetName?.startsWith("actions/")) {
      if (!modules.get(target)?.action || edge.typeOnly) fail(file, edge, "action boundary requires use server; DTOs belong to contracts");
      continue;
    }
    if (target) visitClient(target);
  }
}
for (const [file, module] of modules) if (module.client) visitClient(file);
if (errors.size) {
  console.error([...errors].sort().join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Module boundaries passed: ${modules.size} source modules, ${visited.size} modules in client graphs.`);
}
