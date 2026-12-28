import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { walk, edges, resolve } from "./source-imports.mjs";

const normalize = value => value.replaceAll("\\", "/");
const matches = (file, prefix) => file.startsWith(prefix);
export function ownerOf(file, manifest) {
  const testOwners = Object.entries(manifest.modules).filter(([, module]) => module.unitTests?.includes(normalize(file))).map(([name]) => name);
  if (testOwners.length === 1) return testOwners[0];
  const matchesByModule = Object.entries(manifest.modules).flatMap(([name, module]) =>
    module.paths.filter(prefix => matches(normalize(file), prefix)).map(prefix => ({ name, length: prefix.length })));
  const length = Math.max(0, ...matchesByModule.map(match => match.length));
  const owners = [...new Set(matchesByModule.filter(match => match.length === length).map(match => match.name))];
  if (owners.length > 1) throw new Error(`Ambiguous module ownership: ${file}: ${owners.join(", ")}`);
  return owners[0] ?? null;
}
export function affectedModules(files, manifest, reverseImports = null) {
  const all = Object.keys(manifest.modules).sort();
  const affected = new Set();
  const reasons = [];
  for (const raw of files) {
    const file = normalize(raw);
    const owner = ownerOf(file, manifest);
    if (manifest.globalPaths.some(prefix => matches(file, prefix)) || !owner || owner === "core") {
      return { modules: all, reasons: [`global or unclassified change: ${file}`] };
    }
    affected.add(owner);
    reasons.push(`${file} -> ${owner}`);
  }
  if (!files.length) return { modules: all, reasons: ["no reliable changed-file range; run every module"] };
  if (reverseImports) {
    const visited = new Set(files.map(normalize));
    const queue = [...visited];
    for (let index = 0; index < queue.length; index++) {
      for (const consumer of reverseImports.get(queue[index]) ?? []) {
        if (!visited.has(consumer)) { visited.add(consumer); queue.push(consumer); }
      }
    }
    for (const file of visited) {
      const owner = ownerOf(file, manifest);
      if (owner) affected.add(owner);
    }
    reasons.push("include transitive consumers from both base and head source graphs");
  } else {
    // Used only when no source graph is provided (e.g. standalone planning fixtures).
    let changed = true;
    while (changed) {
      changed = false;
      for (const [name, module] of Object.entries(manifest.modules)) {
        if (!affected.has(name) && module.dependsOn.some(dependency => affected.has(dependency))) {
          affected.add(name); changed = true;
        }
      }
    }
  }
  return { modules: [...affected].sort(), reasons };
}
export function validateManifest(root, manifest) {
  if (manifest.version !== 1 || !manifest.modules.core || !Array.isArray(manifest.globalPaths) || !Array.isArray(manifest.globalTests)) throw new Error("Invalid CI module manifest");
  const assigned = new Map();
  for (const [name, module] of Object.entries(manifest.modules)) {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`Invalid module id: ${name}`);
    for (const field of ["paths", "publicPaths", "dependsOn", "unitTests"]) {
      if (!Array.isArray(module[field]) || module[field].some(value => typeof value !== "string" || !value)) throw new Error(`Invalid ${name}.${field}`);
    }
    for (const dependency of module.dependsOn) {
      if (!manifest.modules[dependency] || dependency === name) throw new Error(`Invalid dependency: ${name} -> ${dependency}`);
    }
    for (const file of module.unitTests) {
      if (!/^tests\/(unit|ci)\/.+\.test\.(ts|mjs)$/.test(file) || !fs.existsSync(path.join(root, file))) throw new Error(`Missing or invalid test: ${name}: ${file}`);
      if (assigned.has(file)) throw new Error(`Test assigned twice: ${file}`);
      assigned.set(file, name);
    }
    for (const prefix of module.paths) {
      if (!prefix.startsWith("src/") || prefix.includes("..") || prefix.includes("\\")) throw new Error(`Invalid source prefix: ${prefix}`);
    }
  }
  for (const file of manifest.globalTests) {
    if (assigned.has(file) || !fs.existsSync(path.join(root, file))) throw new Error(`Missing or duplicate global test: ${file}`);
    assigned.set(file, "global");
  }
  const testFiles = fs.readdirSync(path.join(root, "tests"), { recursive: true }).map(normalize).filter(file => /\.test\.(ts|mjs)$/.test(file));
  for (const file of testFiles) if (!assigned.has(`tests/${file}`)) throw new Error(`Test has no module/global owner: tests/${file}`);
}
export function boundaryError(file, edge, target, manifest) {
  const from = ownerOf(file, manifest), to = ownerOf(target, manifest);
  if (!from || !to || from === to) return null;
  if (!manifest.modules[from].dependsOn.includes(to)) return `${from} must declare dependency on ${to}`;
  if (!manifest.modules[to].publicPaths.some(prefix => matches(target, prefix))) return `${from} imports private ${to} implementation`;
  const symbols = manifest.modules[to].publicSymbols?.[target];
  if (symbols && (!edge.names.length || edge.names.some(name => !symbols.includes(name)))) return `${from} imports non-public symbols from ${to}`;
  const restrictions = manifest.modules[to].allowedImporters?.[target];
  for (const symbol of edge.names) {
    if (restrictions?.[symbol] && !restrictions[symbol].includes(file)) return `${from} may not call this ${to} infrastructure exception`;
  }
  return null;
}
export function checkModules(root, manifest) {
  validateManifest(root, manifest);
  const sourceRoot = path.join(root, "src");
  const errors = new Set();
  const dependencies = new Map();
  for (const file of walk(sourceRoot)) {
    const name = normalize(path.relative(root, file));
    ownerOf(name, manifest);
    for (const edge of edges(file, fs.readFileSync(file, "utf8")).imports) {
      const target = resolve(sourceRoot, file, edge.value);
      if (!target) continue;
      const targetName = normalize(path.relative(root, target));
      const error = boundaryError(name, edge, targetName, manifest);
      if (error) errors.add(`${name}:${edge.line} ${error}: ${edge.value}`);
      const from = ownerOf(name, manifest), to = ownerOf(targetName, manifest);
      if (from && to && from !== to) {
        const key = `${from} -> ${to}: ${targetName}`;
        dependencies.set(key, [...new Set([...(dependencies.get(key) ?? []), ...edge.names])].sort());
      }
    }
  }
  return { errors: [...errors].sort(), dependencies: Object.fromEntries([...dependencies].sort()) };
}
export function changedFiles(root, base, head) {
  // SHAs only: do not treat event data as Git flags, shell fragments or output directives.
  if (!/^[a-f0-9]{40}$/.test(base ?? "") || /^0+$/.test(base) || !/^[a-f0-9]{40}$/.test(head ?? "")) return [];
  try {
    return execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", base, head, "--"], { cwd: root, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 }).split("\0").filter(Boolean);
  } catch {
    return [];
  }
}
export function sourceSnapshot(root, revision = null) {
  if (!revision) return new Map(walk(path.join(root, "src")).map(file => [normalize(path.relative(root, file)), fs.readFileSync(file, "utf8")]));
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error("Invalid source revision");
  const records = execFileSync("git", ["ls-tree", "-r", "-z", revision, "--", "src"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean)
    .map(record => { const [meta, file] = record.split("\t"); return { sha: meta.split(" ")[2], file }; }).filter(record => /\.tsx?$/.test(record.file));
  const blobs = execFileSync("git", ["cat-file", "--batch"], { cwd: root, input: records.map(record => record.sha).join("\n") + "\n", maxBuffer: 64 * 1024 * 1024 });
  let cursor = 0;
  const snapshot = new Map();
  for (const record of records) {
    const newline = blobs.indexOf(10, cursor);
    const header = blobs.subarray(cursor, newline).toString("utf8").split(" ");
    if (header[0] !== record.sha || header[1] !== "blob" || !/^\d+$/.test(header[2])) throw new Error("Invalid Git source blob");
    const size = Number(header[2]);
    cursor = newline + 1;
    snapshot.set(record.file, blobs.subarray(cursor, cursor + size).toString("utf8"));
    cursor += size + 1;
  }
  return snapshot;
}
export function reverseSourceImports(snapshots) {
  const reverse = new Map();
  for (const snapshot of snapshots) {
    for (const [file, text] of snapshot) {
      for (const edge of edges(file, text).imports) {
        const base = edge.value.startsWith("@/") ? "src/" + edge.value.slice(2) : edge.value.startsWith(".") ? path.posix.normalize(path.posix.join(path.posix.dirname(file), edge.value)) : null;
        if (!base) continue;
        const target = [base, base + ".ts", base + ".tsx", base + "/index.ts", base + "/index.tsx"].find(candidate => snapshot.has(candidate));
        if (!target) continue;
        if (!reverse.has(target)) reverse.set(target, new Set());
        reverse.get(target).add(file);
      }
    }
  }
  return reverse;
}
export function moduleDependencies(snapshot, manifest) {
  const dependencies = new Set();
  for (const [target, consumers] of reverseSourceImports([snapshot])) {
    const to = ownerOf(target, manifest);
    for (const consumer of consumers) {
      const from = ownerOf(consumer, manifest);
      if (from && to && from !== to) dependencies.add(`${from} -> ${to}`);
    }
  }
  return [...dependencies].sort();
}
export function addedCyclicDependencies(base, head) {
  const previous = new Set(base), graph = new Map();
  for (const edge of head) {
    const [from, to] = edge.split(" -> ");
    if (!graph.has(from)) graph.set(from, []);
    graph.get(from).push(to);
  }
  return head.filter(edge => {
    if (previous.has(edge)) return false;
    const [from, to] = edge.split(" -> "), queue = [to], visited = new Set();
    for (let index = 0; index < queue.length; index++) {
      const current = queue[index];
      if (current === from) return true;
      if (visited.has(current)) continue;
      visited.add(current);
      queue.push(...(graph.get(current) ?? []));
    }
    return false;
  }).sort();
}
export function planModules(root, manifest, base, head) {
  const files = changedFiles(root, base, head);
  if (!files.length) return affectedModules([], manifest);
  try {
    return affectedModules(files, manifest, reverseSourceImports([sourceSnapshot(root, base), sourceSnapshot(root, head)]));
  } catch {
    return { modules: Object.keys(manifest.modules).sort(), reasons: ["source history unavailable; run every module"] };
  }
}
async function runModule(root, name, manifest) {
  if (!manifest.modules[name]) throw new Error(`Unknown module: ${name}`);
  const files = walk(path.join(root, "src")).map(file => normalize(path.relative(root, file))).filter(file => ownerOf(file, manifest) === name);
  if (!files.length) throw new Error(`Module has no source files: ${name}`);
  const eslint = new ESLint({ cwd: root });
  const results = await eslint.lintFiles(files);
  const formatter = await eslint.loadFormatter("stylish");
  process.stdout.write(formatter.format(results));
  if (results.some(result => result.errorCount > 0)) throw new Error(`Module lint failed: ${name}`);
  const tests = manifest.modules[name].unitTests;
  console.log(`${name}: linted ${files.length} files; ${tests.length} owned test files.`);
  if (!tests.length) {
    console.log("No module-specific unit tests yet; global permissions, database and HTTP gates remain mandatory.");
    return;
  }
  const result = spawnSync(process.execPath, ["--import", "tsx", "--test", ...tests], { cwd: root, stdio: "inherit" });
  if (result.error || result.status !== 0) throw result.error ?? new Error(`Module tests failed: ${name}`);
}
export async function main(args = process.argv.slice(2), root = process.cwd()) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, ".github/ci/modules.json"), "utf8"));
  validateManifest(root, manifest);
  const [command, argument] = args;
  if (command === "plan") {
    const result = planModules(root, manifest, process.env.CI_BASE_SHA, process.env.CI_HEAD_SHA);
    console.log(JSON.stringify(result, null, 2));
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Affected modules: ${result.modules.join(", ")}\n`);
  } else if (command === "check" || command === "graph") {
    const result = checkModules(root, manifest);
    const base = process.env.CI_BASE_SHA || execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    if (!/^[a-f0-9]{40}$/.test(base)) throw new Error("Module comparison base must be a complete commit SHA");
    const baseManifest = JSON.parse(execFileSync("git", ["show", `${base}:.github/ci/modules.json`], { cwd: root, encoding: "utf8" }));
    const introduced = addedCyclicDependencies(moduleDependencies(sourceSnapshot(root, base), baseManifest), moduleDependencies(sourceSnapshot(root), manifest));
    result.errors.push(...introduced.map(edge => `New cyclic module dependency: ${edge}; comparison base ${base}`));
    if (command === "graph") console.log(JSON.stringify(result.dependencies, null, 2));
    if (result.errors.length) throw new Error(result.errors.join("\n"));
    console.log(`Business module boundaries passed: ${Object.keys(manifest.modules).length} modules.`);
  } else if (command === "test") {
    await runModule(root, argument, manifest);
  } else {
    throw new Error("Usage: node scripts/module-ci.mjs plan|check|graph|test <module>");
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
