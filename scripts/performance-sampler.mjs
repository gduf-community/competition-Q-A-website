/* Test-only preload. No public endpoint, SQL text, IP or business data is recorded. */
import fs from "node:fs";
import path from "node:path";
import Module, { syncBuiltinESMExports } from "node:module";
import { monitorEventLoopDelay } from "node:perf_hooks";

if (process.env.PERF_SAMPLE_DIR) {
  const interval = Number(process.env.PERF_SAMPLE_INTERVAL_MS ?? 1000);
  if (![20, 1000].includes(interval)) throw new Error("Unsupported finite performance sample interval");
  const directory = path.resolve(process.env.PERF_SAMPLE_DIR);
  fs.mkdirSync(directory, { recursive: true });
  const output = path.join(directory, `${process.env.PERF_ROLE || "probe"}-${process.pid}.jsonl`);
  const append = fs.appendFileSync.bind(fs);
  const counters = { queries: 0, rows: 0, rowBytes: 0, queryFailures: 0, objects: 0, objectBytes: 0, mmdb: {} };
  const tables = {};
  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  const startedAt = new Date(Date.now() - process.uptime() * 1000).toISOString();
  const snapshot = (phase) => {
    append(output, JSON.stringify({ at: new Date().toISOString(), phase, pid: process.pid, startedAt,
      uptime: process.uptime(), memory: process.memoryUsage(), cpuMicros: process.cpuUsage(), counters, tables,
      eventLoopP95Ms: Number.isFinite(loop.percentile(95)) ? loop.percentile(95) / 1e6 : null }) + "\n");
    loop.reset();
  };
  function recordFile(file, value) {
    if (typeof file !== "string") return;
    if (file.endsWith(".mmdb")) {
      const name = path.basename(file);
      const entry = counters.mmdb[name] ||= { reads: 0, bytes: 0 };
      entry.reads++; entry.bytes += Buffer.byteLength(value);
    }
    if (process.env.UPLOAD_LOCAL_DIR && path.resolve(file).startsWith(path.resolve(process.env.UPLOAD_LOCAL_DIR) + path.sep)) {
      counters.objects++; counters.objectBytes += Buffer.byteLength(value);
    }
  }
  const syncRead = fs.readFileSync;
  fs.readFileSync = function (file, ...args) { const value = syncRead.call(this, file, ...args); recordFile(file, value); return value; };
  const asyncRead = fs.promises.readFile;
  fs.promises.readFile = async function (file, ...args) { const value = await asyncRead.call(this, file, ...args); recordFile(file, value); return value; };
  const patched = new Set();
  const load = Module._load;
  Module._load = function (...args) {
    const exported = load.apply(this, args);
    // pg's ESM entry loads ../lib/index.js, rather than the bare "pg" name.
    if (exported?.Client?.prototype?.query && !patched.has(exported.Client)) {
      patched.add(exported.Client);
      const query = exported.Client.prototype.query;
      exported.Client.prototype.query = function (...parameters) {
        counters.queries++;
        const text = typeof parameters[0] === "string" ? parameters[0] : parameters[0]?.text || "";
        const table = /\b(?:from|into|update)\s+"?([a-z_]+)/i.exec(text)?.[1] || "other";
        tables[table] = (tables[table] || 0) + 1;
        const finish = (error, result) => {
          if (error) counters.queryFailures++;
          else if (result?.rows) { counters.rows += result.rows.length; counters.rowBytes += Buffer.byteLength(JSON.stringify(result.rows)); }
        };
        const last = parameters.length - 1;
        if (typeof parameters[last] === "function") {
          const callback = parameters[last];
          parameters[last] = (error, result) => { finish(error, result); callback(error, result); };
          return query.apply(this, parameters);
        }
        const result = query.apply(this, parameters);
        if (result?.then) return result.then(value => { finish(null, value); return value; }, error => { finish(error); throw error; });
        return result;
      };
    }
    return exported;
  };
  syncBuiltinESMExports();
  snapshot("start");
  setInterval(() => snapshot("sample"), interval).unref();
  process.on("exit", () => snapshot("exit"));
}
