import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Read-only: no application imports, environment loading, database or network.
const args = process.argv.slice(2);
const root = path.resolve(args.find(value => !value.startsWith("--")) ?? path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const relative = (file) => path.relative(root, file).replaceAll("\\", "/");
const read = (file) => fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const file = path.join(dir, entry.name);
  return entry.isDirectory() ? walk(file) : [file];
});

// Facts come from source, not a second manually maintained route/schema table.
function sourceFacts() {
  const routes = [], tables = [], enums = [];
  const http = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;
  for (const file of walk(path.join(root, "src/app")).filter(file => /[/\\]route\.ts$/.test(file))) {
    const ast = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
    const methods = new Set();
    const add = name => { if (name && http.test(name)) methods.add(name); };
    const binding = name => {
      if (ts.isIdentifier(name)) add(name.text);
      else for (const element of name.elements) if (ts.isBindingElement(element)) binding(element.name);
    };
    for (const statement of ast.statements) {
      if (ts.isExportDeclaration(statement)) {
        if (statement.isTypeOnly) continue;
        if (!statement.exportClause) throw new Error(relative(file) + ": wildcard route exports cannot be indexed");
        if (ts.isNamedExports(statement.exportClause)) for (const item of statement.exportClause.elements) if (!item.isTypeOnly) add(item.name.text);
      } else if (statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
        if (ts.isFunctionDeclaration(statement) && statement.body) add(statement.name?.text);
        if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) if (declaration.initializer) binding(declaration.name);
      }
    }
    if (!methods.size) throw new Error(relative(file) + ": no explicit HTTP method export");
    const source = relative(file);
    routes.push({ url: "/" + source.replace(/^src\/app\//, "").replace(/\/route\.ts$/, "").split("/").filter(segment => !/^\(.*\)$/.test(segment)).join("/"), methods: [...methods].sort(), source, sha256: createHash("sha256").update(read(file)).digest("hex") });
  }
  const schema = path.join(root, "src/lib/db/schema");
  for (const file of walk(schema).filter(file => file.endsWith(".ts"))) {
    const ast = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
    const builders = new Map();
    for (const statement of ast.statements) {
      if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== "drizzle-orm/pg-core") continue;
      for (const item of statement.importClause?.namedBindings?.elements ?? []) {
        const original = item.propertyName?.text ?? item.name.text;
        if (["pgTable", "pgEnum"].includes(original)) builders.set(item.name.text, original);
      }
    }
    function visit(node) {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)) {
        const call = node.initializer, builder = builders.get(call.expression.getText(ast));
        if (builder) {
          const [name, body, constraints] = call.arguments;
          if (!name || !ts.isStringLiteralLike(name)) throw new Error(relative(file) + ": schema name must be literal");
          const entry = { name: name.text, export: node.name.text, source: relative(file), line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1 };
          if (builder === "pgTable") {
            if (!body || !ts.isObjectLiteralExpression(body) || body.properties.some(property => !ts.isPropertyAssignment(property))) throw new Error(relative(file) + ": table fields must be explicit");
            entry.fields = body.properties.map(property => ({ property: property.name.getText(ast), declaration: property.initializer.getText(ast) }));
            entry.constraints = constraints?.getText(ast) ?? null;
            tables.push(entry);
          } else {
            if (!body || !ts.isArrayLiteralExpression(body) || body.elements.some(value => !ts.isStringLiteralLike(value))) throw new Error(relative(file) + ": enum values must be literal");
            entry.values = body.elements.map(value => value.text);
            enums.push(entry);
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }
  return { routes: routes.sort((a, b) => a.url.localeCompare(b.url)), tables, enums };
}

const facts = sourceFacts();
if (args.includes("--facts")) {
  console.log(JSON.stringify(facts, null, 2));
  process.exit(0);
}
const failures = [];
const fail = (message) => failures.push(message);
const skippedAgentDirs = new Set([".git", "node_modules", ".next", "build", "dist", "coverage", ".audit"]);
function checkAgentText(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory() && !skippedAgentDirs.has(entry.name) && relative(file) !== "docs/archive") checkAgentText(file);
    else if (entry.isFile() && (/^(?:AGENTS?|CLAUDE|GEMINI|SKILL)\.md$|^\.cursorrules$|^copilot-instructions\.md$|\.mdc$/i.test(entry.name))) {
      if (relative(file) !== "AGENTS.md") fail("Additional agent text requires a new ablation: " + relative(file));
      else if (fs.statSync(file).size > 512) fail("Agent context budget exceeds 512 bytes: AGENTS.md");
    }
  }
}
checkAgentText(root);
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

if (fs.existsSync(path.join(root, "src/actions"))) fail("API repository must not contain Server Actions.");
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
    + " reachable docs/assets, " + facts.routes.length + " API sources, " + facts.tables.length + " schema tables, "
    + sqlFiles.length + " SQL migrations.");
}
