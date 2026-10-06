import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

// Read-only: no application imports, environment loading, database or network.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const relative = (file) => path.relative(root, file).replaceAll("\\", "/");
const read = (file) => fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const file = path.join(dir, entry.name);
  return entry.isDirectory() ? walk(file) : [file];
});
const failures = [];
const fail = (message) => failures.push(message);
const docs = walk(path.join(root, "docs"));
const markdown = [
  path.join(root, "README.md"),
  ...docs.filter((file) => file.endsWith(".md")),
  path.join(root, "src/lib/db/migrations/README.md"),
];

const packageScripts = JSON.parse(read(path.join(root, "package.json"))).scripts;
for (const file of markdown.filter(file => !relative(file).startsWith("docs/archive/"))) {
  for (const command of read(file).matchAll(/(?:pnpm|npm) run ([a-z][a-z0-9:-]*)/g)) {
    if (!(command[1] in packageScripts)) fail("Unknown package script in " + relative(file) + ": " + command[1]);
  }
}

function links(text) {
  // Examples in fenced blocks and inline code are not navigation links.
  let fence;
  const clean = text.split("\n").map((line) => {
    const marker = line.match(/^\s*(\x60{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1][0];
      else if (fence === marker[1][0]) fence = undefined;
      return "";
    }
    return fence ? "" : line.replace(/(\x60+)[^\n]*?\1/g, "");
  }).join("\n").replace(/<!--[\s\S]*?-->/g, "");
  const found = [];
  for (const match of clean.matchAll(/\]\(/g)) {
    let start = match.index + 2;
    let end = start;
    if (clean[start] === "<") {
      end = clean.indexOf(">", ++start);
      if (end >= 0) found.push(clean.slice(start, end));
      continue;
    }
    let depth = 1;
    for (; end < clean.length; end++) {
      if (clean[end] === "\\") { end++; continue; }
      if (clean[end] === "(") depth++;
      if (clean[end] === ")" && --depth === 0) break;
      if (/\s/.test(clean[end]) && depth === 1) break;
    }
    const destination = clean.slice(start, end);
    if (destination) found.push(destination);
  }
  for (const match of clean.matchAll(/^\s{0,3}\[[^\]\n]+\]:\s*(?:<([^>]+)>|(\S+))/gm)) {
    found.push(match[1] ?? match[2]);
  }
  return found;
}

function resolveLink(file, destination) {
  if (/^[a-z][a-z\d+.-]*:|^\/\/|^#/i.test(destination)) return undefined;
  const local = destination.split(/[?#]/)[0];
  if (!local) return undefined;
  let decoded;
  try { decoded = decodeURIComponent(local).replace(/\\([()[\] ])/g, "$1"); }
  catch { fail(relative(file) + ": invalid URL encoding " + destination); return undefined; }
  const target = path.resolve(path.dirname(file), decoded);
  if (!fs.existsSync(target)) fail(relative(file) + ": broken link " + destination);
  return target;
}

const graph = new Map();
for (const file of markdown) {
  if (!fs.existsSync(file)) { fail("Missing entry: " + relative(file)); continue; }
  graph.set(file, links(read(file)).map((destination) => resolveLink(file, destination)).filter(Boolean));
}
const reachable = new Set();
const queue = [path.join(root, "docs/README.md")];
while (queue.length) {
  const file = queue.pop();
  if (reachable.has(file)) continue;
  reachable.add(file);
  queue.push(...(graph.get(file) ?? []));
}
for (const file of docs) {
  if (!reachable.has(file)) fail("Not reachable from docs/README.md: " + relative(file));
}
const moduleIndex = path.join(root, "docs/modules/README.md");
for (const file of walk(path.dirname(moduleIndex)).filter((file) => file.endsWith(".md") && file !== moduleIndex)) {
  if (!(graph.get(moduleIndex) ?? []).includes(file)) fail("Module missing from index: " + relative(file));
}

const indexPath = path.join(root, "docs/路由与接口索引.md");
const routeRows = read(indexPath).split("\n").filter((line) => line.startsWith("|"));
const routeFiles = walk(path.join(root, "src/app")).filter((file) => /[/\\](page\.tsx|route\.ts)$/.test(file));
const indexed = new Set();
const methods = (source) => {
  const exports = [...source.matchAll(/export\s+(?:async\s+)?function\s+(\w+)|export\s+(?:const|let|var)\s+(\w+)|export\s+(?:const\s+)?\{([^}]+)\}/g)];
  const names = exports.flatMap((match) => [match[1], match[2], ...(match[3]?.split(",").map((name) => name.trim().split(/\s+as\s+/).at(-1)) ?? [])]);
  return [...new Set(names.filter((name) => /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(name)))].sort();
};
const rowTargets = routeRows.map((row) => ({ row, targets: links(row).map((destination) => resolveLink(indexPath, destination)) }));
for (const file of routeFiles) {
  const sourcePath = relative(file);
  const row = rowTargets.find((entry) => entry.targets.includes(file))?.row;
  if (!row) { fail("Route source missing from index: " + sourcePath); continue; }
  indexed.add(file);
  const url = "/" + sourcePath.replace(/^src\/app\//, "").replace(/\/?(page\.tsx|route\.ts)$/, "")
    .split("/").filter((segment) => segment && !/^\(.*\)$/.test(segment)).join("/");
  const cells = row.split("|").map((cell) => cell.trim().replaceAll(String.fromCharCode(96), ""));
  if (cells[1] !== url) fail("Wrong route URL: " + sourcePath);
  if (file.endsWith("route.ts") && cells[2] !== methods(read(file)).join("、")) fail("Wrong route methods: " + sourcePath);
}
for (const file of (graph.get(indexPath) ?? [])) {
  if (/[/\\](page\.tsx|route\.ts)$/.test(file) && !indexed.has(file)) fail("Stale indexed route: " + relative(file));
}
for (const file of walk(path.join(root, "src/actions")).filter((file) => file.endsWith(".ts"))) {
  if (!(graph.get(indexPath) ?? []).includes(file)) fail("Action source missing: " + relative(file));
}

for (const name of ["数据库表字段映射.md", "数据库表字段映射_查询白名单标注版.md"]) {
  const markers = [...read(path.join(root, "docs", name)).matchAll(/<!-- source-sha256: (\S+) ([a-f0-9]{64}) -->/g)];
  if (!markers.length) fail("Missing source fingerprint: " + name);
  for (const [, source, expected] of markers) {
    const actual = createHash("sha256").update(read(path.join(root, source))).digest("hex");
    if (actual !== expected) fail("Reference stale, synchronize content and fingerprint: " + name + " <- " + source);
  }
}
const sqlFiles = fs.readdirSync(path.join(root, "src/lib/db/migrations")).filter((name) => name.endsWith(".sql")).sort();
for (const entry of ["docs/服务器迁移说明.md", "src/lib/db/migrations/README.md"]) {
  const rows = read(path.join(root, entry)).split("\n").filter((line) => line.startsWith("|"));
  const listed = new Set(rows.flatMap((line) => [...line.matchAll(/(\d{4}_[a-z0-9_]+\.sql)/g)].map((match) => match[1])));
  for (const name of sqlFiles) if (!listed.has(name)) fail(entry + ": migration not listed " + name);
  for (const name of listed) if (!sqlFiles.includes(name)) fail(entry + ": stale migration " + name);
}

const migrationManual = path.join(root, "docs/生产数据库迁移与回滚手册.md");
if (!(graph.get(migrationManual) ?? []).includes(path.join(root, "docs/服务器迁移说明.md"))) {
  fail("Production migration manual must link the authoritative per-file server record.");
}

if (failures.length) {
  console.error(failures.join("\n"));
  console.error("Documentation check failed: " + failures.length + " issue(s).");
  process.exitCode = 1;
} else {
  console.log("Documentation check passed: " + markdown.length + " Markdown files, " + docs.length
    + " reachable docs/assets, " + routeFiles.filter((file) => file.endsWith("page.tsx")).length
    + " pages, " + routeFiles.filter((file) => file.endsWith("route.ts")).length + " API sources, "
    + sqlFiles.length + " SQL migrations.");
}
