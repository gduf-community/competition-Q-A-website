import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { walk, edges, resolve } from "./source-imports.mjs";

function copyDirectory(source, destination) {
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name), to = path.join(destination, entry.name);
    if (entry.isDirectory()) copyDirectory(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
    else throw new Error("Unexpected link in API runtime assets: " + from);
  }
}
function rebaseArtifactLinks(artifact) {
  const pending = [artifact];
  const links = [];
  for (let index = 0; index < pending.length; index++) {
    for (const entry of fs.readdirSync(pending[index], { withFileTypes: true })) {
      const file = path.join(pending[index], entry.name);
      if (entry.isSymbolicLink()) links.push(file);
      else if (entry.isDirectory()) pending.push(file);
    }
  }
  for (const link of links) {
    const target = fs.realpathSync(link);
    if (target.startsWith(artifact + path.sep)) continue;
    if (!target.startsWith(path.join(repository, "node_modules") + path.sep)) throw new Error("Unexpected external runtime link: " + link);
    const internal = path.join(artifact, path.relative(repository, target));
    if (!fs.existsSync(internal)) throw new Error("Runtime dependency was not traced: " + internal);
    fs.unlinkSync(link);
    // Windows Next uses absolute junctions. Bind them to the artifact, never the source.
    fs.symlinkSync(path.relative(path.dirname(link), internal), link, process.platform === "win32" ? "junction" : "dir");
  }
  for (const link of links) if (!fs.realpathSync(link).startsWith(artifact + path.sep)) throw new Error("API artifact depends on the source installation: " + link);
}

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export function prepareApi(root = repository, outputName = "api") {
  const source = path.join(root, "src");
  if (!["api", "api-test"].includes(outputName)) throw new Error("Invalid API staging name");
  const output = path.join(root, "build", outputName);
  // Fixed, ignored staging directory only. Never clear the checkout or runtime data.
  if (path.dirname(output) !== path.join(root, "build")) throw new Error("Invalid API staging path");
  const dependencyLink = path.join(output, "node_modules");
  if (fs.existsSync(dependencyLink) && fs.lstatSync(dependencyLink).isSymbolicLink()) fs.unlinkSync(dependencyLink);
  fs.rmSync(output, { recursive: true, force: true });
  fs.mkdirSync(output, { recursive: true });
  const routes = walk(path.join(source, "app/api")).filter(file => file.endsWith("route.ts"));
  const forbiddenInput = /(?:^|\/)(?:sql-console[^/]*|admin-sql-console[^/]*)|\/api\/admin\/analytics\/(?:sql|schema)(?:\/|$)/;
  const assertAllowedInput = file => {
    const relative = path.relative(root, file).replaceAll(path.sep, "/");
    if (forbiddenInput.test(relative)) throw new Error("SQL console is forbidden in the API artifact: " + relative);
  };
  for (const route of routes) assertAllowedInput(route);
  const queue = [...routes, path.join(source, "proxy.ts"), path.join(source, "lib/security/header-policy.ts")];
  const instrumentation = path.join(source, "instrumentation.ts");
  if (fs.existsSync(instrumentation)) queue.push(instrumentation);
  const selected = new Set();
  for (let index = 0; index < queue.length; index++) {
    const file = queue[index];
    assertAllowedInput(file);
    if (selected.has(file)) continue;
    selected.add(file);
    const text = fs.readFileSync(file, "utf8");
    const parsedModule = edges(file, text);
    if (parsedModule.client || parsedModule.action) throw new Error("API graph imports client/Action module: " + file);
    for (const edge of parsedModule.imports) {
      const target = resolve(source, file, edge.value);
      if (target) {
        if (!target.startsWith(source + path.sep)) throw new Error("Dependency outside API source: " + target);
        queue.push(target);
      }
      else if (edge.value.startsWith("@/") || edge.value.startsWith(".")) throw new Error("Unresolved API dependency: " + edge.value + " in " + file);
    }
    const relative = path.relative(source, file);
    if (relative.startsWith("components" + path.sep) || relative.startsWith("actions" + path.sep) || /(^|[\\/])(page|layout)\.tsx?$/.test(relative)) {
      throw new Error("API graph imports Web/Action entry: " + relative);
    }
    const destination = path.join(output, "src", relative);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(file, destination);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  fs.writeFileSync(path.join(output, "package.json"), JSON.stringify({ name: "competition-api", private: true, version: manifest.version, engines: manifest.engines, dependencies: manifest.dependencies, devDependencies: manifest.devDependencies }, null, 2));
  const config = JSON.parse(fs.readFileSync(path.join(root, "tsconfig.json"), "utf8"));
  config.include = ["next-env.d.ts", "src/**/*.ts", "src/**/*.tsx", ".next/types/**/*.ts"];
  config.exclude = ["node_modules"];
  fs.writeFileSync(path.join(output, "tsconfig.json"), JSON.stringify(config, null, 2));
  fs.copyFileSync(path.join(root, ".node-version"), path.join(output, ".node-version"));
  fs.writeFileSync(path.join(output, "next.config.ts"), `import path from "node:path";
import { CACHE_HEADERS, getSecurityHeaders, PATH_CACHE_OVERRIDES, PRIVATE_API_PATHS, PRIVATE_NO_STORE_HEADERS, toConfigHeaders } from "./src/lib/security/header-policy";
export default {
  poweredByHeader: false,
  output: "standalone",
  serverExternalPackages: ["xlsx"],
  turbopack: { root: path.resolve(process.cwd(), "../..") },
  experimental: { cpus: 2 },
  outputFileTracingRoot: path.resolve(process.cwd(), "../.."),
  // Sharp's Windows addon also needs its sibling libvips DLLs at runtime.
  outputFileTracingIncludes: { "/*": ["../../node_modules/.pnpm/@img+sharp-win32-*/node_modules/@img/sharp-win32-*/lib/*"] },
  async headers() {
    return [
      { source: "/(.*)", headers: toConfigHeaders(getSecurityHeaders(process.env.NODE_ENV === "production")) },
      ...PRIVATE_API_PATHS.map(route => ({ source: route + "/:path*", headers: toConfigHeaders(PRIVATE_NO_STORE_HEADERS) })),
      ...Object.entries(PATH_CACHE_OVERRIDES).map(([source, policy]) => ({ source, headers: toConfigHeaders(CACHE_HEADERS[policy]) })),
      { source: "/api/health", headers: toConfigHeaders(CACHE_HEADERS.privateNoStore) },
    ];
  },
};
`);
  // Node resolves the frozen dependency installation in the ancestor repository.
  const inventory = routes.map(file => ({
    source: path.relative(root, file).replaceAll(path.sep, "/"),
    path: "/" + path.relative(path.join(source, "app"), path.dirname(file)).replaceAll(path.sep, "/"),
    audience: file.includes(path.sep + "admin" + path.sep) ? "management" : file.includes(path.sep + "me" + path.sep) ? "self" : "route-defined",
  }));
  fs.writeFileSync(path.join(output, "api-inputs.json"), JSON.stringify({ version: 1, routes: inventory, modules: [...selected].map(file => path.relative(root, file).replaceAll(path.sep, "/")).sort() }, null, 2));
  return { output, routes: routes.length, modules: selected.size };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = prepareApi();
  console.log(JSON.stringify(result));
  if (process.argv[2] !== "--prepare-only") {
    const built = spawnSync(process.execPath, [path.join(repository, "node_modules/next/dist/bin/next"), "build"], { cwd: result.output, stdio: "inherit", windowsHide: true, env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } });
    console.log("Next build exit: " + built.status);
    if (built.error) throw built.error;
    if (built.status !== 0) process.exit(built.status ?? 1);
    const artifact = path.join(result.output, ".next/standalone/build/api");
    if (!fs.existsSync(path.join(artifact, "server.js"))) throw new Error("API standalone server is missing");
    rebaseArtifactLinks(path.join(result.output, ".next/standalone"));
    console.log("Copy API static files");
    copyDirectory(path.join(result.output, ".next/static"), path.join(artifact, ".next/static"));
    console.log("Copy API GeoIP files");
    const geo = path.join(repository, "data/geoip");
    if (fs.existsSync(geo)) copyDirectory(geo, path.join(artifact, "data/geoip"));
    fs.copyFileSync(path.join(result.output, "api-inputs.json"), path.join(artifact, "api-inputs.json"));
    console.log("API artifact: " + path.join(result.output, ".next/standalone"));
  }
}
