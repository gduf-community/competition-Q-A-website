import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { edges } from "./source-imports.mjs";

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const normalize = value => value.replaceAll("\\", "/");
const sourceExtensions = ["", ".ts", ".tsx", ".js", ".mjs", ".css", "/index.ts", "/index.tsx"];
const allowedLib = /^(lib\/(contracts\/[^/]+|types|utils|competition-date|competition-status|competition-recognition|safe-storage|award-levels|award-image-url|profile-labels|image-utils)|contexts\/theme-context)\.tsx?$/;
const allowedComponent = /^components\/(marketing|motion|ui|shared|competitions)\//;
const allowedEnv = new Set(["NODE_ENV", "PORTAL_PUBLIC_API_ORIGIN", "PORTAL_SYNTHETIC_PREVIEW", "NEXT_PUBLIC_BUSINESS_ORIGIN", "NEXT_PUBLIC_PORTAL_ORIGIN"]);
function all(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (["node_modules", ".next", "shared"].includes(entry.name)) return [];
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? all(file) : [file];
  });
}
export function inspectSource(file, text) {
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  function visit(node) {
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      (node.arguments.length !== 1 || !ts.isStringLiteralLike(node.arguments[0]))) throw new Error("Computed import: " + file);
    if (ts.isImportEqualsDeclaration(node)) throw new Error("Import assignment: " + file);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  const result = edges(file, text);
  if (result.action || /["']use server["']/.test(text)) throw new Error("Server Action: " + file);
  if (/process\.env\[|process\[|import\.meta\.env/.test(text)) throw new Error("Computed environment access: " + file);
  for (const match of text.matchAll(/process\.env\.([A-Z0-9_]+)/g)) {
    if (!allowedEnv.has(match[1])) throw new Error("Private environment: " + match[1]);
  }
  return result.imports.map(edge => edge.value);
}
export function graph(base = repository) {
  const app = path.join(base, "public-portal");
  const manifest = JSON.parse(fs.readFileSync(path.join(app, "package.json")));
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
  const packageAllow = new Set(["next", "react", "react-dom", "lucide-react", "framer-motion", "@radix-ui/react-slot", "@radix-ui/react-avatar", "class-variance-authority", "clsx", "tailwind-merge", "typescript", "@types/node", "@types/react", "@types/react-dom", "tailwindcss", "@tailwindcss/postcss", "tw-animate-css", "@tailwindcss/typography"]);
  for (const name of Object.keys(dependencies)) if (!packageAllow.has(name)) throw new Error("Forbidden dependency: " + name);
  const safeScripts = { dev: "next dev --webpack", build: "next build --webpack", start: "next start", typecheck: "next typegen && tsc --noEmit --incremental false" };
  if (JSON.stringify(manifest.scripts) !== JSON.stringify(safeScripts)) throw new Error("Unexpected installation/build hook");
  const config = JSON.parse(fs.readFileSync(path.join(app, "tsconfig.json")));
  if (config.extends || JSON.stringify(config.compilerOptions.paths) !== JSON.stringify({ "@/*": ["./shared/*"] })) throw new Error("Unexpected config/alias");
  const queue = all(app).filter(file => /\.(tsx?|m?js|css)$/.test(file) && !file.endsWith("next-env.d.ts"));
  queue.push(path.join(base, "src/app/globals.css"));
  const visited = new Set();
  const shared = [];
  while (queue.length) {
    const file = queue.shift();
    if (visited.has(file)) continue;
    visited.add(file);
    const relative = normalize(path.relative(base, file));
    if (relative.startsWith("..")) throw new Error("Escaped graph: " + relative);
    if (relative.startsWith("src/")) {
      const source = relative.slice(4);
      if (!allowedComponent.test(source) && !allowedLib.test(source) && !["app/globals.css", "styles/launch-ui-utils.css"].includes(source)) throw new Error("Private module: " + relative);
      shared.push(relative);
    } else if (!relative.startsWith("public-portal/")) throw new Error("Private config: " + relative);
    const text = fs.readFileSync(file, "utf8");
    const imports = file.endsWith(".css") ? [...text.matchAll(/@(?:import|plugin)\s+["']([^"']+)["']/g)].map(match => match[1]) : inspectSource(file, text);
    for (const value of imports) {
      let target;
      if (value.startsWith("@/")) target = path.join(base, "src", value.slice(2));
      else if (value.startsWith(".")) {
        // The app's shared CSS is copied from this reviewed source before build.
        target = value.includes("shared/app/globals.css") ? path.join(base, "src/app/globals.css") : path.resolve(path.dirname(file), value);
      } else {
        const name = value.startsWith("@") ? value.split("/").slice(0, 2).join("/") : value.split("/")[0];
        if (!dependencies[name] || /next\/(headers|server)|next-auth|server-only/.test(value)) throw new Error("Forbidden package import: " + value + " in " + relative);
        continue;
      }
      const found = sourceExtensions.map(ext => target + ext).find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
      if (!found) throw new Error("Unresolved import: " + value + " in " + relative);
      queue.push(found);
    }
  }
  return shared.sort();
}
function prepare() {
  const files = graph();
  const shared = path.join(repository, "public-portal/shared");
  if (path.dirname(shared) !== path.join(repository, "public-portal")) throw new Error("Unsafe generated destination");
  fs.rmSync(shared, { recursive: true, force: true });
  for (const source of files) {
    const destination = path.join(shared, source.slice(4));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(repository, source), destination);
  }
  return files;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = process.argv[2] ?? "check";
  const files = command === "prepare" || command === "export" ? prepare() : graph();
  if (command === "export") {
    const destination = path.resolve(process.argv[3] ?? "");
    if (!process.argv[3] || fs.existsSync(destination)) throw new Error("Export needs a fresh destination");
    fs.mkdirSync(destination, { recursive: true });
    for (const file of [...all(path.join(repository, "public-portal")), ...files.map(source => path.join(repository, "public-portal/shared", source.slice(4)))]) {
      if (/next-env\.d\.ts|tsbuildinfo/.test(file)) continue;
      const target = path.join(destination, path.relative(path.join(repository, "public-portal"), file));
      fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(file, target);
    }
    const lock = fs.readFileSync(path.join(repository, "pnpm-lock.yaml"), "utf8");
    const importer = lock.match(/\n  public-portal:\n([\s\S]*?)(?=\n\S|\n  [\w.-]+:)/)?.[1];
    if (!importer) throw new Error("Missing locked public importer");
    fs.writeFileSync(path.join(destination, "pnpm-lock.yaml"), lock.slice(0, lock.indexOf("importers:")) + "importers:\n\n  .:\n" + importer + lock.slice(lock.indexOf("\npackages:")));
    fs.writeFileSync(path.join(destination, "SOURCE-MANIFEST.json"), JSON.stringify({ contractVersion: 1, sourceFiles: files.map(file => ({ path: file, sha256: createHash("sha256").update(fs.readFileSync(path.join(repository, file))).digest("hex") })) }, null, 2));
    fs.copyFileSync(path.join(repository, ".node-version"), path.join(destination, ".node-version"));
  }
  console.log("Public portal complete graph: " + files.length + " shared sources; " + command + " passed");
}
