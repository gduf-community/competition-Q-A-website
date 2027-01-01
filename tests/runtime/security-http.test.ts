import { getPublicAssetVersion } from "@/server/services/public-asset-service";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { makeSearchProjection } from "@/lib/server/search-sql";
import { encode } from "next-auth/jwt";
import { clubsData } from "@/lib/data/clubs";
import sharp from "sharp";
import * as XLSX from "xlsx";

const browserDoneFile = process.env.TEST_BROWSER_DONE_FILE;
const awardStoragePort = process.env.TEST_OFFICIAL_AWARDS_S3_PORT;
const awardBucket = "synthetic-awards-" + randomUUID();
let verifyPrivateSources: (() => Promise<void>) | undefined;
const testRegexEnabled = process.env.TEST_SEARCH_REGEX_ENABLED === "true";
const runtimeDirectory = path.join(process.cwd(), "build/api");
const rawUrl = process.env.TEST_DATABASE_URL;
if (!rawUrl) throw new Error("TEST_DATABASE_URL is required; production connections are never accepted.");
const dbUrl = new URL(rawUrl);
if (!["postgres:", "postgresql:"].includes(dbUrl.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(dbUrl.hostname) || !/^\/[a-z0-9_]+_test$/.test(dbUrl.pathname) || dbUrl.search) {
  throw new Error("HTTP tests require a disposable loopback PostgreSQL *_test database without URL options.");
}
const databaseName = `http_${randomUUID().replaceAll("-", "")}_test`;
const setupPool = new Pool({ connectionString: rawUrl });
dbUrl.pathname = `/${databaseName}`;
const pool = new Pool({ connectionString: dbUrl.toString() });
const port = Number(process.env.TEST_HTTP_PORT ?? 55440);
if (!Number.isInteger(port) || port < 1024 || port > 65000) throw new Error("Invalid TEST_HTTP_PORT");
const teamCompetitionId = randomUUID();
const messagingCompetitionId = randomUUID();
const messagingMode = process.env.TEST_MESSAGING_MODE ?? "enabled";
if (!["enabled", "off", "read-only"].includes(messagingMode)) throw new Error("Invalid TEST_MESSAGING_MODE");
const browserIndividualCompetitionId = "00000000-0000-4000-8000-000000009998";
const apiOrigin = `http://127.0.0.1:${port}`;
const webDirectory = process.env.TEST_WEB_DIRECTORY;
const sampleDirectory = process.env.TEST_PUBLIC_READ_SAMPLE_DIRECTORY;
if (sampleDirectory && !path.isAbsolute(sampleDirectory)) throw new Error("Absolute synthetic resource output required");
const sampleArgs = sampleDirectory ? ["--import", pathToFileURL(path.join(process.cwd(), "scripts/performance-sampler.mjs")).href] : [];
if (webDirectory && !path.isAbsolute(webDirectory)) throw new Error("TEST_WEB_DIRECTORY must be an absolute built Web checkout");
const origin = webDirectory ? `http://127.0.0.1:${port+1}` : apiOrigin;
const previewOrigin = `http://127.0.0.1:${port+2}`;
const webChildren: ChildProcess[] = [];
const webIngresses: ReturnType<typeof createServer>[] = [];
const secret = "http-regression-synthetic-secret-32-characters";
const serviceToken = "c".repeat(64);
const cookieName = "__Secure-authjs.session-token";
const csrf = "synthetic-csrf-token";
const cookieFor = async (uid: string) => `${cookieName}=${await encode({ token: { uid }, secret, salt: cookieName })}; competition_csrf_token=${csrf}`;
let child: ChildProcess | undefined;
let databaseCreated = false;
let storageRoot: string | undefined;
let serverOutput = "";
let collectedPoolTimings: string[] | undefined;

const faultFile = process.env.TEST_PUBLIC_READ_FAULT_FILE;
const suppliedRuntime = process.env.TEST_PUBLIC_READ_API_RUNTIME;
if (faultFile && (!browserDoneFile || !webDirectory || !suppliedRuntime || port > 64990) || suppliedRuntime && !faultFile) throw new Error("Frozen runtime requires an owned synthetic browser fault fixture");
let faultRuntimeManifest: { sha: string; payloadSha256: string } | undefined;
if ([faultFile, suppliedRuntime].some(value => value && !path.isAbsolute(value))) throw new Error("Absolute synthetic diagnostic paths required");
const faultEvents: Record<string, unknown>[] = [];
let faultEventsTruncated = false, fixtureStopping = false, restartFor = -1;
let pendingRestart: Promise<void> | undefined;
const faultEvent = (record: Record<string, unknown>) => { if (faultEvents.length < 10000) faultEvents.push({ at: new Date().toISOString(), ...record }); else faultEventsTruncated = true; };
async function readFaultControl() {
  if (!faultFile) return { mode: "healthy", id: 0 };
  const info = await stat(faultFile); if (!info.isFile() || info.size > 1024) throw new Error("Finite synthetic fault control required");
  const value = JSON.parse(await readFile(faultFile, "utf8")) as { mode?: unknown; id?: unknown };
  const allowed = ["healthy", "gate403", "gate502", "gate503", "gate504", "gateTimeout", "data502", "data503", "data504", "dataTimeout", "notices503", "asset503", "storage503", "noticeStorage503", "offline", "restart"];
  if (typeof value.mode !== "string" || !allowed.includes(value.mode) || typeof value.id !== "number" || !Number.isSafeInteger(value.id) || value.id < 0 || value.id > 10000) throw new Error("Unknown synthetic fault");
  return { mode: value.mode, id: value.id };
}
function collectDiagnosticOutput(handle: ChildProcess, role: string) {
  handle.on("error", () => { if (faultFile) faultEvent({ event: "process-error", role }); });
  for (const stream of [handle.stdout, handle.stderr]) {
    let pendingLine = "";
    stream?.on("data", data => {
      serverOutput = (serverOutput + String(data)).slice(-12000);
      const lines = (pendingLine + String(data)).split(/\r?\n/); pendingLine = lines.pop()!;
      for (const line of lines) {
        if (role === "api" && line.includes('[api:awards:public:timing]') && collectedPoolTimings && collectedPoolTimings.length < 1000) collectedPoolTimings.push(line);
        const match = /^(\[api:public-read:timing\]|\[web:public-read\]|\[db:pool:acquire\]) (\{.*\})$/.exec(line);
        if (faultFile && match) try { faultEvent({ event: "timing", role, record: JSON.parse(match[2]) }); } catch { faultEvent({ event: "invalid-timing", role }); }
      }
    });
  }
}

let adminCookie = "";
let studentCookie = "";
let avatarKey = "";
let studentId = "";
let adminId = "";
let redisRequests = 0;
const syntheticRedis = createServer((_request, response) => {
  redisRequests++;
  response.writeHead(500).end("External Redis must not be used by HTTP tests");
});

// Loopback-only REST fixture for production-required distributed password-reset
// limits. No real Redis credentials or external services enter this harness.
const rateBuckets = new Map<string, { count: number; expires: number }>();
const localRateRedis = createServer(async (incoming, response) => {
  try {
    assert.equal(incoming.url, "/pipeline");
    assert.equal(incoming.headers.authorization, "Bearer synthetic-local-rate-token");
    let raw = "";
    for await (const chunk of incoming) { raw += String(chunk); if (raw.length > 65536) throw new Error("Fixture request too large"); }
    const results = (JSON.parse(raw) as Array<[string, string, ...Array<string | number>]>).map(commandInput => {
      const [command, key, milliseconds] = commandInput;
      if (command === "EVAL") {
        const dimensions = Number(milliseconds);
        assert.ok(Number.isSafeInteger(dimensions) && dimensions > 0 && dimensions <= 3);
        const keys = commandInput.slice(3, 3 + dimensions).map(String);
        const args = commandInput.slice(3 + dimensions).map(Number);
        assert.equal(args.length, dimensions * 2);
        // External Redis fixture only. The exact Lua is separately verified on
        // a real Redis server; here preserve its ordered counter/TTL protocol.
        for (let index = 0; index < dimensions; index++) {
          const now = Date.now();
          let bucket = rateBuckets.get(keys[index]);
          if (!bucket || bucket.expires <= now) bucket = { count: 0, expires: now + args[index * 2] };
          bucket.count++;
          if (!Number.isFinite(bucket.expires)) bucket.expires = now + args[index * 2];
          rateBuckets.set(keys[index], bucket);
          if (bucket.count > args[index * 2 + 1]) return { result: [index + 1, Math.max(1, bucket.expires - now)] };
        }
        return { result: [0, 0] };
      }
      let entry = rateBuckets.get(key);
      if (entry && entry.expires <= Date.now()) { rateBuckets.delete(key); entry = undefined; }
      if (command === "INCR") { entry ??= { count: 0, expires: Infinity }; entry.count++; rateBuckets.set(key, entry); return { result: entry.count }; }
      if (command === "PTTL") return { result: !entry ? -2 : entry.expires === Infinity ? -1 : Math.max(0, entry.expires - Date.now()) };
      if (command === "PEXPIRE") { if (entry) entry.expires = Date.now() + Number(milliseconds); return { result: entry ? 1 : 0 }; }
      if (command === "DEL") return { result: rateBuckets.delete(key) ? 1 : 0 };
      throw new Error("Unsupported fixture command");
    });
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(results));
  } catch { response.writeHead(400).end(); }
});

before(async () => {
  // Build explicitly first. Never invoke the migration-running application start script.
  await readFile(path.join(runtimeDirectory, ".next", "BUILD_ID"));

  let apiServer = path.join(runtimeDirectory, ".next/standalone/build/api/server.js");
  if (suppliedRuntime) {
    const manifest = JSON.parse(await readFile(path.join(suppliedRuntime, "runtime-manifest.json"), "utf8"));
    if (manifest.unit !== "api" || manifest.repository !== "gduf-community/competition-Q-A-website" || !/^[a-f0-9]{40}$/.test(manifest.sha) || manifest.server !== "build/api/server.js" ||
        createHash("sha256").update(await readFile(path.join(suppliedRuntime, "runtime.tar.gz"))).digest("hex") !== manifest.payloadSha256) throw new Error("Frozen synthetic runtime identity differs");
    if (manifest.sha !== process.env.TEST_PUBLIC_READ_API_SHA) throw new Error("Expected frozen synthetic source differs");
    faultRuntimeManifest = manifest;
    apiServer = path.join(suppliedRuntime, manifest.server);
    await readFile(path.join(path.dirname(apiServer), ".next/BUILD_ID"));
    if (faultFile) faultEvent({ event: "runtime", source: manifest.sha, archiveSha256: manifest.payloadSha256 });
  }
  await setupPool.query(`CREATE DATABASE "${databaseName}"`);
  databaseCreated = true;
  process.env.DATABASE_URL = dbUrl.toString();
  process.env.PG_SSL = "false";
  const directory = new URL("../../src/lib/db/migrations/", import.meta.url);
  const client = await pool.connect();
  try {
    for (const file of (await readdir(directory)).filter(name => name.endsWith(".sql")).sort()) {
      await client.query("BEGIN");
      try { await client.query(await readFile(new URL(file, directory), "utf8")); await client.query("COMMIT"); }
      catch (error) { await client.query("ROLLBACK"); throw error; }
    }
  } finally { client.release(); }
  adminId = randomUUID();
  studentId = randomUUID();
  if (browserDoneFile) {
    const competitionId = browserIndividualCompetitionId;
    const author = randomUUID();
    await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,\'浏览器合成作者\',$2)',[author,`${author}@example.invalid`]);
    for(let i=0;i<21;i++) {
      const id=i ? randomUUID() : competitionId;
      const row={title:`浏览器数学测试${i}`,category:"C++ a.b",department:"合成学院"};
      await pool.query("INSERT INTO competition(id,slug,title,category,department,summary,status,competition_year,search_text) VALUES($1,$2,$3,$4,$5,'synthetic','registration_open',9998,$6)",[id,id,row.title,row.category,row.department,makeSearchProjection(row)]);
    }
    for(let i=0;i<21;i++) {
      const row={title:`浏览器问答数学${i}`,body:"合成正文 C++ a.b"};
      await pool.query("INSERT INTO question(competition_id,author_id,title,body,search_text) VALUES($1,$2,$3,$4,$5)",[competitionId,author,row.title,row.body,makeSearchProjection(row)]);
    }
  }
  if (browserDoneFile) {
    const { hash } = await import("bcryptjs");
    await pool.query('INSERT INTO "user"(id,name,email,password_hash) VALUES ($1,$2,$3,$4)', [randomUUID(), "合成浏览器管理员", "browser-admin@example.invalid", await hash("synthetic-browser-password-99", 10)]);
    await pool.query("INSERT INTO role_assignment(user_id,role,scope_type) SELECT id,'super_admin','global' FROM \"user\" WHERE email=$1", ["browser-admin@example.invalid"]);
  }
  await pool.query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3),($4,$5,$6)', [adminId, "HTTP管理员", `${adminId}@example.invalid`, studentId, "HTTP学生", `${studentId}@example.invalid`]);
  await pool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES ($1,'super_admin','global')", [adminId]);
  adminCookie = await cookieFor(adminId);
  studentCookie = await cookieFor(studentId);
  storageRoot = await mkdtemp(path.join(tmpdir(), "competition-http-storage-"));
  const avatarDir = path.join(storageRoot, "private", "avatar", `user-${studentId}`);
  await mkdir(avatarDir, { recursive: true });
  await writeFile(path.join(avatarDir, "http.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=", "base64"));
  avatarKey = `uploads/private/avatar/user-${studentId}/http.png`;
  await new Promise<void>(resolve => syntheticRedis.listen(0, "127.0.0.1", resolve));
  const address = syntheticRedis.address();
  if (!address || typeof address === "string") throw new Error("Synthetic Redis did not start");
  await new Promise<void>(resolve => localRateRedis.listen(0, "127.0.0.1", resolve));
  const localRateAddress = localRateRedis.address();
  if (!localRateAddress || typeof localRateAddress === "string") throw new Error("Local Redis fixture did not start");
  const inheritedEnv = { ...process.env, UPSTASH_REDIS_REST_URL: `http://127.0.0.1:${address.port}`, UPSTASH_REDIS_REST_TOKEN: "synthetic-redis-token" };

  let diagnosticStorage: Record<string, string> = {};
  if (awardStoragePort) {
    const secretAccessKey = process.env.TEST_OFFICIAL_AWARDS_S3_SECRET;
    if (!process.env.TEST_OFFICIAL_AWARDS_BROWSER_FIXTURE || !browserDoneFile || !webDirectory || faultFile ||
        !/^\d+$/.test(awardStoragePort) || +awardStoragePort < 1024 || +awardStoragePort > 65535 || !secretAccessKey) {
      throw new Error("Private bucket testing requires the disposable loopback awards fixture");
    }
    const endpoint = "http://127.0.0.1:" + awardStoragePort;
    const { S3Client, CreateBucketCommand, GetObjectCommand, ListObjectsV2Command } = await import("@aws-sdk/client-s3");
    const credentials = { accessKeyId: "synthetic-awards", secretAccessKey };
    const store = new S3Client({ endpoint, region: "us-east-1", forcePathStyle: true, credentials });
    await store.send(new CreateBucketCommand({ Bucket: awardBucket }));
    diagnosticStorage = { UPLOAD_STORAGE_DRIVER: "s3", S3_PROVIDER: "s3", S3_ENDPOINT: endpoint, S3_FORCE_PATH_STYLE: "true",
      S3_REGION: "us-east-1", S3_BUCKET: awardBucket, S3_ACCESS_KEY_ID: credentials.accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey, S3_OBJECT_PREFIX: "uploads" };
    verifyPrivateSources = async () => {
      try {
        const listing = await store.send(new ListObjectsV2Command({ Bucket: awardBucket }));
        const { rows } = await pool.query("SELECT source_file_key FROM official_award_import_batch");
        assert.equal(rows.length, 5);
        assert.deepEqual(listing.Contents?.map(item => item.Key).sort(), rows.map(row => row.source_file_key).sort());
        for (const { source_file_key: Key } of rows) {
          assert.match(Key, /^uploads\/private\/official-awards\/[a-f0-9-]{36}\.source$/);
          const result = await store.send(new GetObjectCommand({ Bucket: awardBucket, Key }));
          assert.match(result.CacheControl ?? "", /private, no-store/);
          assert.ok((await result.Body!.transformToByteArray()).byteLength > 0);
          const anonymous = await fetch(endpoint + "/" + awardBucket + "/" + Key, { redirect: "manual" });
          assert.ok([401, 403, 404].includes(anonymous.status));
          await anonymous.body?.cancel();
        }
        console.log("PASS five private S3 objects, matching database references, anonymous reads denied");
      } finally { store.destroy(); }
    };
  }
  if (faultFile) {
    const objectServer = createServer(async (incoming, response) => {
      try {
        if (!["GET", "HEAD"].includes(incoming.method ?? "")) { response.writeHead(405).end(); return; }
        const key = decodeURIComponent(new URL(incoming.url ?? "/", "http://127.0.0.1").pathname).replace(/^\/synthetic\//, "");
        if (!/^uploads\/(?:public|private)\/(?:award|avatar|club|rich_text)\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(key)) { response.writeHead(404).end(); return; }
        const control = await readFaultControl();
        if ((control.mode === "storage503" && key.endsWith(".png")) || (control.mode === "noticeStorage503" && key.endsWith(".html"))) {
          faultEvent({ event: "storage-failure", id: control.id, mode: control.mode, method: incoming.method, status: 503 });
          response.writeHead(503, { "content-type": "application/xml" }).end("<Error><Code>ServiceUnavailable</Code></Error>"); return;
        }
        const file = path.resolve(storageRoot!, key.slice("uploads/".length));
        if (!file.startsWith(path.resolve(storageRoot!) + path.sep)) throw new Error("Synthetic object path escaped");
        let info;
        try { info = await stat(file); } catch { response.writeHead(404, { "content-type": "application/xml" }).end("<Error><Code>NoSuchKey</Code></Error>"); return; }
        if (!info.isFile() || info.size > 1024 * 1024) throw new Error("Synthetic object byte cap");
        const body = await readFile(file);
        faultEvent({ event: "storage-read", id: control.id, mode: control.mode, method: incoming.method, bytes: body.length, html: key.endsWith(".html") });
        response.writeHead(200, { "content-type": key.endsWith(".html") ? "text/html; charset=utf-8" : "image/png", "content-length": body.length, etag: '"' + createHash("sha256").update(body).digest("hex") + '"', "last-modified": info.mtime.toUTCString() });
        response.end(incoming.method === "HEAD" ? undefined : body);
      } catch { if (!response.headersSent) response.writeHead(503); response.end(); }
    });
    await new Promise<void>((resolve, reject) => { objectServer.once("error", reject); objectServer.listen(port + 6, "127.0.0.1", resolve); }); webIngresses.push(objectServer);
    diagnosticStorage = { UPLOAD_STORAGE_DRIVER: "s3", S3_PROVIDER: "s3", S3_ENDPOINT: "http://127.0.0.1:" + (port + 6), S3_FORCE_PATH_STYLE: "true", S3_REGION: "us-east-1", S3_BUCKET: "synthetic", S3_ACCESS_KEY_ID: "synthetic", S3_SECRET_ACCESS_KEY: "synthetic", AWS_MAX_ATTEMPTS: "1", S3_OBJECT_PREFIX: "uploads" };
  }
  const serverArgs = [...sampleArgs, apiServer];
  const apiSpawnOptions = {
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
    env: { ...inheritedEnv, TEAM_ENROLLMENT_ENABLED: "true", TEAM_ENROLLMENT_COMPETITION_IDS: [teamCompetitionId, messagingCompetitionId].join(","), ...(sampleDirectory ? { PERF_SAMPLE_DIR: sampleDirectory, PERF_ROLE: "api" } : {}), HOSTNAME: "127.0.0.1", PORT: String(port), NODE_ENV: "production" as const, DATABASE_URL: dbUrl.toString(), PG_SSL: "false", PG_POOL_MAX: process.env.PG_POOL_MAX ?? "5", AUTH_SECRET: secret, EMAIL_CODE_HASH_SECRET: secret, AUTH_URL: origin,
      MESSAGING_ENABLED: String(messagingMode !== "off"), MESSAGING_READ_ONLY: String(messagingMode === "read-only"),
      MESSAGING_TEAM_ENABLED: "true", MESSAGING_REGISTRATION_ENABLED: "true", MESSAGING_ADMIN_ENABLED: "true", MESSAGING_SITE_ENABLED: "true",
      PERSONAL_DATA_ENCRYPTION_KEY_ID: "synthetic", PERSONAL_DATA_ENCRYPTION_KEYS: JSON.stringify({ synthetic: "b".repeat(64) }),
      NEXT_PUBLIC_APP_URL: origin, WEB_TRUSTED_ORIGIN: origin, API_SERVICE_TOKEN: serviceToken, PERSONAL_DATA_ENCRYPTION_KEY: "http-regression-synthetic-key", MVP_ALLOW_ENV_SESSION_FALLBACK: "false",
      // Explicit synthetic configuration prevents dotenv restoring external credentials.
      UPSTASH_REDIS_REST_URL: `http://127.0.0.1:${localRateAddress.port}`, UPSTASH_REDIS_REST_TOKEN: "synthetic-local-rate-token",
      UPLOAD_STORAGE_DRIVER: "local", UPLOAD_LOCAL_DIR: storageRoot, UPLOAD_MAX_FILE_MB: "20", OFFICIAL_AWARDS_ENCRYPTION_KEY: "a".repeat(64), NEXT_TELEMETRY_DISABLED: "1", SEARCH_REGEX_ENABLED: String(testRegexEnabled), ...diagnosticStorage },
  };
  child = spawn(process.execPath, serverArgs, apiSpawnOptions);

  let diagnosticApiOrigin = apiOrigin;
  if (faultFile) {
    const apiProxy = createServer(async (incoming, response) => {
      try {
        const control = await readFaultControl(), route = new URL(incoming.url ?? "/", apiOrigin).pathname;
        const gate = route === "/api/web/access", data = /^\/api\/awards(?:\/|$)/.test(route);
        const targeted = control.mode.startsWith("gate") && gate || control.mode.startsWith("data") && data || control.mode === "notices503" && route === "/api/notices/published" || control.mode === "asset503" && route === "/api/portal/assets";
        if (control.mode === "restart" && gate && restartFor !== control.id) {
          restartFor = control.id;
          const previous = child!;
          const stopped = previous.exitCode === null ? new Promise<void>(resolve => previous.once("exit", () => resolve())) : Promise.resolve();
          if (previous.exitCode === null) previous.kill(); await stopped;
          faultEvent({ event: "api-stopped", id: control.id, pid: previous.pid, exitCode: previous.exitCode, signal: previous.signalCode });
          pendingRestart = (async () => { await delay(2000); if (!fixtureStopping) { child = spawn(process.execPath, serverArgs, apiSpawnOptions); collectDiagnosticOutput(child, "api"); faultEvent({ event: "api-restarted", id: control.id, pid: child.pid }); } })();
        }
        if (control.mode === "offline" && gate) { faultEvent({ event: "disconnected", id: control.id }); incoming.socket.destroy(); return; }
        if (targeted) {
          if (control.mode.endsWith("Timeout")) {
            faultEvent({ event: "upstream-delay", id: control.id, mode: control.mode });
            await new Promise<void>(resolve => { const timer = setTimeout(resolve, gate ? 11000 : 16000); response.once("close", () => { clearTimeout(timer); resolve(); }); });
          }
          if (!response.destroyed) { const code = Number(/(403|502|503|504)$/.exec(control.mode)?.[1] ?? 504); faultEvent({ event: "upstream-response", id: control.id, mode: control.mode, status: code }); response.writeHead(code, { "content-type": "application/json", "cache-control": "private, no-store" }).end(JSON.stringify({ message: "Synthetic upstream fault." })); }
          return;
        }
        const upstream = httpRequest({ hostname: "127.0.0.1", port, path: incoming.url, method: incoming.method, headers: { ...incoming.headers, host: new URL(apiOrigin).host } }, result => {
          if (result.statusCode && result.statusCode >= 400) faultEvent({ event: "real-api-error", id: control.id, status: result.statusCode, requestId: result.headers["x-request-id"] ?? null });
          response.writeHead(result.statusCode ?? 502, result.headers); result.pipe(response);
        });
        upstream.on("error", () => { faultEvent({ event: "upstream-unreachable", id: control.id }); if (!response.headersSent) response.writeHead(502); response.end(); });
        incoming.on("aborted", () => upstream.destroy()); response.on("close", () => { if (!response.writableEnded) upstream.destroy(); }); incoming.pipe(upstream);
      } catch { if (!response.headersSent) response.writeHead(503); response.end(); }
    });
    await new Promise<void>((resolve, reject) => { apiProxy.once("error", reject); apiProxy.listen(port + 5, "127.0.0.1", resolve); }); webIngresses.push(apiProxy); diagnosticApiOrigin = "http://127.0.0.1:" + (port + 5);
  }
  if (webDirectory) {
    await readFile(path.join(webDirectory, ".next", "BUILD_ID"));
    // Web starts without any database, authentication or storage management credentials.
    const webEnv = Object.fromEntries(["PATH", "SystemRoot", "ComSpec", "TEMP", "TMP", "USERPROFILE"].filter(name => process.env[name]).map(name => [name, process.env[name]!]));
    for (const [release, ingressPort, webPort] of [["trusted", port+1, port+3], ["public", port+2, port+4]] as const) {
      const processHandle = spawn(process.execPath, [...sampleArgs, path.join(webDirectory, "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(webPort)], {
        cwd: webDirectory, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
        env: {...webEnv, ...(sampleDirectory ? { PERF_SAMPLE_DIR: sampleDirectory, PERF_ROLE: "web-"+release } : {}), NODE_ENV: "production", API_ORIGIN: diagnosticApiOrigin, API_SERVICE_TOKEN: serviceToken, WEB_TRUSTED_ORIGIN: origin, WEB_RELEASE_MODE: release, HALL_OF_FAME_HIERARCHY_ENABLED: process.env.HALL_OF_FAME_LEVELS_ENABLED, WEB_CLIENT_IP_HEADER: "x-real-ip", NEXT_TELEMETRY_DISABLED: "1", SEARCH_REGEX_ENABLED: String(testRegexEnabled)},
      });
      webChildren.push(processHandle);
      collectDiagnosticOutput(processHandle, "web-" + release);
      // Test-only ingress: an explicit synthetic test header selects fixture IPs; browsers use loopback.
      // This loopback fixture is not a third production runtime or proof of Zeabur header behavior.
      const ingress=createServer((incoming,response)=>{
        const headers: Record<string,string|string[]|undefined>={...incoming.headers,host:`127.0.0.1:${ingressPort}`,"x-real-ip":incoming.headers["x-test-client-ip"] ?? incoming.socket.remoteAddress};
        delete headers["x-test-client-ip"];
        const upstream=httpRequest({hostname:"127.0.0.1",port:webPort,path:incoming.url,method:incoming.method,headers},result=>{
          response.writeHead(result.statusCode ?? 502,result.headers); result.pipe(response);
        });
        upstream.on("error",()=>{if(!response.headersSent)response.writeHead(502);response.end();});
        incoming.on("aborted",()=>upstream.destroy());
        response.on("close",()=>{if(!response.writableEnded)upstream.destroy();});
        incoming.pipe(upstream);
      });
      await new Promise<void>((resolve,reject)=>{ingress.once("error",reject);ingress.listen(ingressPort,"127.0.0.1",resolve);}); webIngresses.push(ingress);
    }
  }
  collectDiagnosticOutput(child, "api");
  let spawnError: Error | undefined;
  child.on("error", error => { spawnError = error; });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (spawnError) throw spawnError;
    if (child.exitCode !== null) throw new Error(`HTTP server exited: ${serverOutput}`);
    try { if ((await request("/api/me/session")).status === 401) return; } catch { /* Await only this newly spawned local server. */ }
    await delay(100);
  }
  throw new Error(`HTTP server did not become ready: ${serverOutput}`);
});

after(async () => {
  if (browserDoneFile && webDirectory) {
    console.log("Synthetic browser environment ready at " + origin + "; disposable browser-admin@example.invalid");
    let complete = false;
    for (let attempt = 0; attempt < 3000; attempt++) {
      try { await readFile(browserDoneFile); complete = true; break; } catch { await delay(200); }
    }
    if (!complete) console.error("Browser verification window expired; cleaning synthetic data.");
  }
  fixtureStopping = true;
  await pendingRestart;
  for (const ingress of webIngresses) {ingress.closeAllConnections();await new Promise<void>((resolve,reject)=>ingress.close(error=>error?reject(error):resolve()));}
  for (const webChild of webChildren) if (webChild.exitCode === null && webChild.signalCode === null) {
    const stopped = new Promise<void>(resolve => webChild.once("exit", () => resolve()));
    webChild.kill(); await Promise.race([stopped, delay(5000).then(() => {throw new Error("Web test process did not stop");})]);
  }
  if (child && child.exitCode === null && child.signalCode === null) {
    const stopped = new Promise<void>(resolve => child!.once("exit", () => resolve()));
    child.kill();
    await Promise.race([stopped, delay(5000).then(() => { throw new Error("Local HTTP server did not stop"); })]);
  }
  if (localRateRedis.listening) await new Promise<void>((resolve, reject) => localRateRedis.close(error => error ? reject(error) : resolve()));
  if (syntheticRedis.listening) await new Promise<void>((resolve, reject) => syntheticRedis.close(error => error ? reject(error) : resolve()));
  if (faultFile) await writeFile(faultFile + ".events.json", JSON.stringify({ events: faultEvents, truncated: faultEventsTruncated }));
  const globals = globalThis as typeof globalThis & { __competitionPool?: Pool; __competitionDb?: unknown };
  await globals.__competitionPool?.end(); delete globals.__competitionPool; delete globals.__competitionDb;
  let storageFailure: unknown;
  try { await verifyPrivateSources?.(); } catch (error) { storageFailure = error; }
  await pool.end();
  try {
    if (databaseCreated) await setupPool.query(`DROP DATABASE "${databaseName}"`);
    if (storageFailure) throw storageFailure;
  }
  finally {
    await setupPool.end();
    if (storageRoot) {
      const resolved = path.resolve(storageRoot);
      if (path.dirname(resolved) !== path.resolve(tmpdir()) || !path.basename(resolved).startsWith("competition-http-storage-")) throw new Error("Unexpected storage cleanup target");
      await rm(resolved, { recursive: true, force: true });
    }
  }
});

function request(route: string, init: RequestInit = {}) {
  if (!webDirectory) return apiRequest(route, init);
  const headers = new Headers(init.headers);
  if (!headers.has("x-forwarded-for")) headers.set("x-forwarded-for", "127.0.0.1");
  if (webDirectory && !headers.has("x-test-client-ip")) headers.set("x-test-client-ip", headers.get("x-forwarded-for")!);
  return fetch(origin + route, { ...init, headers, redirect: "manual", signal: init.signal ?? AbortSignal.timeout(5000) });
}
// Private API tests use an explicit service identity; browser denial tests still call Web.
function apiRequest(route: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", "Bearer " + serviceToken);
  headers.set("x-forwarded-host", new URL(origin).host);
  headers.set("x-forwarded-proto", "http");
  if (!headers.has("x-forwarded-for")) headers.set("x-forwarded-for", "127.0.0.1");
  return fetch(apiOrigin + route, { ...init, headers, redirect: "manual", signal: init.signal ?? AbortSignal.timeout(5000) });
}

test("personal awards distinguish an empty account from a database failure", { skip: !webDirectory }, async () => {
  const headers = { cookie: studentCookie };
  const empty = await request("/me/achievements", { headers });
  assert.equal(empty.status, 200);
  assert.match(await empty.text(), /暂无奖状/);
  await pool.query("ALTER TABLE award_certificate RENAME TO temporarily_unavailable_certificates");
  try {
    const unavailable = await apiRequest("/api/me/award-certificates", { headers });
    assert.equal(unavailable.status, 500);
    assert.doesNotMatch(await unavailable.text(), /"awards"/);
    const page = await request("/me/achievements", { headers });
    assert.doesNotMatch(await page.text(), /暂无奖状/);
  } finally {
    await pool.query("ALTER TABLE temporarily_unavailable_certificates RENAME TO award_certificate");
  }
});

if (process.env.TEST_HONOR_BROWSER_FIXTURE === "1") test("honor browser verification fixture", async () => {
  if (!browserDoneFile || !webDirectory || !storageRoot) throw new Error("Requires the paired disposable browser harness");
  const competitionId = "00000000-0000-4000-8000-000000009998";
  const { rows: [owner] } = await pool.query('SELECT id FROM "user" WHERE email=$1', ["browser-admin@example.invalid"]);
  const image = `uploads/public/award/${competitionId}/synthetic.png`;
  await mkdir(path.join(storageRoot, "public", "award", competitionId), { recursive: true });
  await sharp({ create: { width: 80, height: 60, channels: 3, background: "blue" } }).png()
    .toFile(path.join(storageRoot, "public", "award", competitionId, "synthetic.png"));
  await pool.query(`INSERT INTO award_certificate(user_id,competition_id,competition_title,status,award_year,award_level,image_url)
    SELECT $1,$2,'合成星河建模大赛' || repeat('长标题',12),'approved',2026,
      CASE WHEN n=22 THEN '二等奖' ELSE '一等奖' END,$3 FROM generate_series(1,22) n`, [owner.id, competitionId, image]);
  await pool.query(`INSERT INTO award_certificate(user_id,competition_id,competition_title,status,award_year,image_url)
    VALUES($1,$2,'待审合成证书','pending',2025,$3),($1,'legacy','失联合成证书','rejected',2024,$3)`, [owner.id, competitionId, image]);
  await pool.query("INSERT INTO hall_of_fame_entry(user_id,tag,status,bio) VALUES($1,'星河人物','active','合成公开事迹')", [owner.id]);
});

if (process.env.TEST_HALL_PHOTO_BROWSER_FIXTURE) test("hall photo browser verification fixture", async () => {
  if (!browserDoneFile || !webDirectory) throw new Error("Requires the disposable paired browser harness");
  const { hash } = await import("bcryptjs");
  await pool.query('UPDATE "user" SET name=$2, email=$3, password_hash=$4 WHERE id=$1',
    [studentId, "本地验收成员", "hall-browser-student@example.invalid", await hash("synthetic-browser-password-99", 10)]);
  const invitation = await apiRequest("/api/admin/hall-of-fame", {
    method: "POST", headers: { origin, cookie: adminCookie, "x-csrf-token": csrf, "content-type": "application/json" },
    body: JSON.stringify({ userId: studentId, level: 3, memberStatus: "serving", achievementYear: 2023,
      eventYear: 2024, inductionReason: "合成初次入选" }),
  });
  assert.equal(invitation.status, 201, await invitation.clone().text());
  await writeFile(process.env.TEST_HALL_PHOTO_BROWSER_FIXTURE!, JSON.stringify({ origin }));
});

if (process.env.TEST_CLUB_BROWSER_FIXTURE) test("club browser verification fixture", async () => {
  if (!browserDoneFile || !webDirectory) throw new Error("Browser verification requires the paired disposable harness");
  const clubSlug = clubsData[0].id;
  const headers = { origin, cookie: adminCookie, "x-csrf-token": csrf };
  const image = await sharp({ create: { width: 4, height: 4, channels: 3, background: "blue" } }).png().toBuffer();
  const form = new FormData(); form.set("scope", "club"); form.set("clubSlug", clubSlug);
  form.set("files", new File([new Uint8Array(image)], "synthetic-browser.png", { type: "image/png" }));
  const uploaded = await request("/api/uploads", { method: "POST", headers, body: form });
  assert.equal(uploaded.status, 201, await uploaded.clone().text());
  const created = await request(`/api/admin/clubs/${clubSlug}/contents`, { method: "POST", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ commandId: randomUUID(), contentType: "announcement", title: "治理合成草稿", content: "<p>治理合成正文</p>", coverImage: (await uploaded.json()).files[0].publicUrl }) });
  assert.equal(created.status, 201, await created.clone().text());
  const data = (await created.json()).data;
  await writeFile(process.env.TEST_CLUB_BROWSER_FIXTURE!, JSON.stringify({ origin, clubSlug, contentId: data.id }));
});

test("teacher registration grants public read-only access and links advisors without team access", async () => {
  const email = randomUUID() + "@example.invalid";
  const headers = { origin, "content-type": "application/json", "x-csrf-token": csrf, cookie: "competition_csrf_token=" + csrf };
  const oversized = await request("/api/auth/register/teacher", {
    method: "POST", headers, body: JSON.stringify({ email, password: "Synthetic42".repeat(1600) }),
  });
  assert.equal(oversized.status, 413);
  const registered = await request("/api/auth/register/teacher", {
    method: "POST", headers, body: JSON.stringify({ email, password: "T9" + randomUUID(), role: "super_admin" }),
  });
  assert.equal(registered.status, 201, await registered.clone().text());
  const { user } = await registered.json();
  const cookie = `${cookieName}=${await encode({ token: { uid: user.id }, secret, salt: cookieName })}; ${headers.cookie}`;
  const session = await request("/api/me/session", { headers: { cookie } });
  assert.equal(session.status, 200);
  const teacher = (await session.json()).user;
  assert.deepEqual(teacher.roles, ["teacher_user"]);
  assert.equal(teacher.role, "teacher_user");
  assert.equal(teacher.capabilities.canAccessDashboard, false);
  assert.equal((await request("/api/admin/users", { headers: { cookie } })).status, 403);
  for (const [method, route] of [
    ["POST", "/api/applications"], ["POST", "/api/teams"], ["POST", "/api/questions/commands"],
    ["POST", "/api/me/notices/read"], ["PUT", "/api/me/profile"], ["POST", "/api/uploads"],
    ["PATCH", "/api/admin/users/" + user.id], ["DELETE", "/api/admin/users/" + studentId],
  ]) {
    const denied = await request(route, { method, headers: { ...headers, cookie }, body: "{}" });
    assert.equal(denied.status, 403, route);
    assert.equal((await denied.json()).code, "FORBIDDEN", route);
  }
  const admin = { ...headers, cookie: adminCookie };
  const list = await request("/api/admin/users?q=" + encodeURIComponent("教师"), { headers: admin });
  assert.ok((await list.json()).users.some((item: { id: string }) => item.id === user.id));
  const edit = (body: unknown) => request("/api/admin/users/" + user.id, { method: "PATCH", headers: admin, body: JSON.stringify(body) });
  assert.equal((await edit({ roleAssignments: [{ role: "super_admin" }] })).status, 422);
  assert.equal((await edit({ clubAssignment: { clubSlug: clubsData[0].id, action: "grant", expectedAssignmentId: null } })).status, 422);
  assert.equal((await edit({ profile: { name: "合成老师", college: "合成学院" } })).status, 200);
  const competitionId = randomUUID();
  await pool.query(`INSERT INTO competition (id,slug,title,category,status,summary,department,registration_mode,max_team_size,max_advisors)
    VALUES ($1,$2,'教师关联测试','数学','registration_open','摘要','学院','individual',1,2)`, [competitionId, competitionId]);
  assert.equal((await apiRequest("/api/portal/competitions/" + competitionId, { headers: { cookie } })).status, 200);
  const advisor = { name: "合成老师", college: "合成学院", major: "数学", phone: "13800000001", email: email.toUpperCase() };
  const student = await piiOperator([{ role: "student_user" }]);
  const created = await request("/api/applications", { method: "POST", headers: { ...headers, cookie: student.cookie },
    body: JSON.stringify({ competitionId, mode: "individual", applicantName: "合成学生", email: student.id + "@example.invalid",
      studentId: "202600001", college: "合成学院", major: "数学", grade: "2026", phone: "13800000000",
      advisors: [advisor, { ...advisor, email: studentId + "@example.invalid", memberUserId: user.id }] }),
  });
  assert.equal(created.status, 201, await created.clone().text());
  const id = (await created.json()).application.id;
  const rows = await pool.query(`SELECT m.member_user_id FROM registration_team_member m JOIN registration r ON m.registration_id=r.id
    WHERE r.registration_no=$1 AND m.member_role='advisor' ORDER BY m.sort_order`, [id]);
  assert.deepEqual(rows.rows.map(row => row.member_user_id), [user.id, null]);
  for (const viewer of [cookie, studentCookie]) {
    assert.equal((await request("/api/me/applications/" + id, { headers: { cookie: viewer } })).status, 404);
    const mine = await request("/api/me/applications", { headers: { cookie: viewer } });
    assert.equal((await mine.json()).applications.some((item: { id: string }) => item.id === id), false);
  }
});

test("admin profile edits are privileged, partial and preserve grants and protected fields", async () => {
  const target = await piiOperator([{ role: "temporary_admin", expiresAt: new Date(Date.now() + 3600000) }]);
  const path = "/api/admin/users/" + target.id;
  const read = (cookie: string) => request(path, { headers: { cookie } });
  const save = (body: unknown) => request(path, { method: "PATCH",
    headers: { cookie: adminCookie, origin, "x-csrf-token": csrf, "content-type": "application/json" }, body: JSON.stringify(body) });
  for (const role of ["supervisor", "security_admin"]) {
    const viewer = await piiOperator([{ role }]);
    assert.equal((await read(viewer.cookie)).status, 403);
  }
  const profile = { name: "合成姓名", studentNo: "2026Ab123", major: "数学", phone: "13800000055", nickname: "合成昵称", birthday: "2001-04-03", gender: "female" };
  const saved = await save({ profile });
  assert.equal(saved.status, 200, await saved.clone().text());
  const result = await saved.json();
  assert.equal(result.user.roleAssignments[0].id, target.grantIds[0]);
  assert.ok(!JSON.stringify(result).includes(profile.phone));
  const response = await read(adminCookie);
  assertSecurity(response, true);
  const actual = (await response.json()).profile;
  assert.deepEqual(actual, { ...profile, college: "", grade: "", className: "" });
  const stored = (await pool.query('SELECT phone,phone_hash,phone_ciphertext,student_no,student_no_hash,student_no_ciphertext FROM "user" WHERE id=$1', [target.id])).rows[0];
  assert.ok(stored.phone_hash && stored.phone_ciphertext && stored.student_no_hash && stored.student_no_ciphertext);
  assert.notEqual(stored.phone, profile.phone);
  assert.notEqual(stored.student_no, profile.studentNo);
  for (const invalid of [{ name: "  " }, { studentNo: "1234" }, { email: "other@example.invalid" }, { birthday: "2025-02-30" }]) {
    assert.equal((await save({ profile: invalid })).status, 422);
  }
  assert.equal((await save({ profile: { phone: "", studentNo: "", nickname: "新昵称" }, status: "disabled", roleAssignments: [{ role: "supervisor" }] })).status, 200);
  const reloaded = (await (await read(adminCookie)).json()).profile;
  assert.deepEqual(reloaded, { ...actual, phone: "", studentNo: "", nickname: "新昵称" });
  const audit = await pool.query(`SELECT metadata_json FROM event_log WHERE event_type='admin.user.updated' AND target_id=$1`, [target.id]);
  assert.ok(!JSON.stringify(audit.rows).includes(profile.phone));
});

test("user update commands are atomic on invalid assignments and audit failures", async () => {
  const target = await piiOperator([]);
  const send = (body: unknown) => apiRequest(`/api/admin/users/${target.id}`, {
    method: "PATCH", headers: { cookie: adminCookie, origin, "x-csrf-token": csrf, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const invalid = await send({ status: "disabled", roleAssignments: [{ role: "competition_admin", competitionId: randomUUID() }] });
  assert.equal(invalid.status, 400, await invalid.text());
  assert.equal((await pool.query('SELECT status FROM "user" WHERE id=$1', [target.id])).rows[0].status, "active",
    "a rejected combined command must not commit the status first");
  await pool.query(`CREATE FUNCTION reject_user_update_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.event_type='admin.user.updated' THEN RAISE EXCEPTION 'synthetic_user_audit_failure'; END IF; RETURN NEW; END $$`);
  await pool.query("CREATE TRIGGER reject_user_update_audit BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION reject_user_update_audit()");
  try {
    const rejected = await send({ status: "disabled", profile: { name: "应回滚", nickname: "应回滚" }, roleAssignments: [{ role: "business_admin" }] });
    assert.equal(rejected.status, 400, await rejected.clone().text());
    assert.deepEqual(await rejected.json(), { message: "更新用户失败，请稍后重试。" });
    assert.notEqual((await pool.query('SELECT name FROM "user" WHERE id=$1', [target.id])).rows[0].name, "应回滚");
    assert.equal((await pool.query("SELECT 1 FROM user_profile WHERE user_id=$1", [target.id])).rowCount, 0);
    assert.equal((await pool.query('SELECT status FROM "user" WHERE id=$1', [target.id])).rows[0].status, "active");
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM role_assignment WHERE user_id=$1 AND revoked_at IS NULL AND role='business_admin'", [target.id])).rows[0].n, 0);
  } finally {
    await pool.query("DROP TRIGGER reject_user_update_audit ON event_log");
    await pool.query("DROP FUNCTION reject_user_update_audit()");
  }
  const saved = await send({ status: "disabled", roleAssignments: [{ role: "business_admin" }] });
  assert.equal(saved.status, 200, await saved.clone().text());
  const payload = await saved.json();
  assert.equal(payload.user.status, "disabled");
  assert.deepEqual(payload.user.roleAssignments.map((grant: { role: string }) => grant.role), ["business_admin"]);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM event_log WHERE target_id=$1 AND event_type='admin.user.updated'", [target.id])).rows[0].n, 1);
});

test("hall of fame 189 HTTP enforces current permission, bounds invites and prevents direct activation", async () => {
  const { adminHallOfFameEntryResponseSchema, hallOfFameCandidatesResponseSchema } = await import("@/lib/contracts/hall-of-fame");
  const candidate = await piiOperator([]);
  const oldCandidate = await piiOperator([]);
  const oldEmail = `${oldCandidate.id}@example.invalid`;
  const manager = await piiOperator([{ role: "temporary_admin", expiresAt: new Date(Date.now() + 3600_000) }]);
  const expired = await piiOperator([{ role: "temporary_admin", expiresAt: new Date(0) }]);
  const revoked = await piiOperator([{ role: "temporary_admin", revokedAt: new Date() }]);
  const supervisor = await piiOperator([{ role: "supervisor" }]);
  const name = `合成候选${candidate.id}`;
  await pool.query('UPDATE "user" SET name=$2, grade=$3 WHERE id=$1', [candidate.id, name, "2025"]);
  const adminPath = "/api/admin/hall-of-fame";
  const searchPath = `${adminPath}/candidates?q=${encodeURIComponent(name)}`;
  const newRequest = {
    userId: candidate.id, level: 1, memberStatus: "serving",
    achievementYear: 2024, eventYear: 2025, inductionReason: "合成入选理由", memberNumber: "25-01-001",
  };
  const search = (cookie?: string, path = searchPath) => apiRequest(path, { headers: cookie ? { cookie } : undefined });
  const send = (cookie: string, body: object | string, path = adminPath, method = "POST") =>
    apiRequest(path, { method, headers: { cookie, origin, "x-csrf-token": csrf, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body) });
  assert.equal((await search()).status, 401);
  for (const { cookie } of [candidate, expired, revoked, supervisor]) {
    assert.equal((await search(cookie)).status, 403);
    assert.equal((await send(cookie, newRequest)).status, 403);
  }
  for (const query of ["q=", "q=%20", "q=" + "a".repeat(51), "q=one&q=two"]) {
    assert.equal((await search(manager.cookie, `${adminPath}/candidates?${query}`)).status, 400);
  }
  const response = await search(manager.cookie);
  assert.equal(response.status, 200);
  assertSecurity(response, true);
  const candidates = hallOfFameCandidatesResponseSchema.parse(await response.json());
  assert.deepEqual(candidates.users.map((row) => [row.id, row.grade, row.alreadyInvited]), [[candidate.id, "2025", false]]);
  for (const invalid of [
    { ...newRequest, email: oldEmail }, { ...newRequest, level: 4 },
    { ...newRequest, achievementYear: 2101 }, { ...newRequest, userId: "invalid" },
    { ...newRequest, inductionReason: "" }, { email: oldEmail, status: "active" },
    { ...newRequest, memberNumber: "25-1-001" },
  ]) {
    assert.equal((await send(manager.cookie, invalid)).status, 400);
  }
  assert.equal((await send(manager.cookie, JSON.stringify({ pad: "x".repeat(33_000) }))).status, 413);
  const race = await Promise.all([send(adminCookie, newRequest), send(manager.cookie, newRequest)]);
  assert.deepEqual(race.map((item) => item.status).sort(), [201, 409]);
  const saved = adminHallOfFameEntryResponseSchema.parse(await race.find((item) => item.status === 201)!.json()).data;
  assert.equal(saved.status, "invited");
  assert.equal(saved.memberNumber, "25-01-001");
  assert.equal((await race.find((item) => item.status === 409)!.json()).code, "ALREADY_INVITED");
  const old = await send(adminCookie, { email: oldEmail, status: "candidate", tag: "合成标签" });
  assert.equal(old.status, 201, await old.clone().text());
  const oldEntry = adminHallOfFameEntryResponseSchema.parse(await old.json()).data;
  assert.equal(oldEntry.memberNumber, null);
  assert.equal((await send(adminCookie, { status: "active" }, `${adminPath}/${oldEntry.id}`, "PUT")).status, 409);
  assert.equal((await apiRequest(`/api/profiles/${oldCandidate.id}`)).status, 404);

  let limited: Response | undefined;
  for (let attempt = 0; attempt < 31 && !limited; attempt++) {
    const result = await search(manager.cookie);
    if (result.status === 429) limited = result;
    else await result.body?.cancel();
  }
  assert.ok(limited?.headers.get("retry-after"));
  assertSecurity(limited!, true);
  assert.ok(!(await limited!.text()).includes(name));
});

test("hall of fame 190 portraits stay private until the current consented reference is published", async () => {
  const uid = randomUUID();
  const supervisor = randomUUID();
  const reviewer = randomUUID();
  for (const user of [uid, supervisor, reviewer]) {
    await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,$2,$3)', [user, "合成成员", `${user}@example.invalid`]);
  }
  await pool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES($1,'supervisor','global'),($2,'temporary_admin','global')", [supervisor, reviewer]);
  const ownerCookie = await cookieFor(uid);
  const supervisorCookie = await cookieFor(supervisor);
  const reviewerCookie = await cookieFor(reviewer);
  const original = await sharp({ create: { width: 1200, height: 900, channels: 3, background: "#184481" } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const upload = (file: Uint8Array<ArrayBuffer>, cookie = ownerCookie) => {
    const form = new FormData();
    form.set("scope", "hall_portrait");
    form.set("files", new File([file], "fixture.jpg", { type: "image/png" }));
    return apiRequest("/api/uploads", { method: "POST", body: form, headers: { origin, cookie, "x-csrf-token": csrf } });
  };
  assert.equal((await upload(new Uint8Array(original), studentCookie)).status, 403);
  const { rows: [entry] } = await pool.query(
    "INSERT INTO hall_of_fame_entry(user_id,tag,status) VALUES($1,'合成标签','invited') RETURNING id", [uid],
  );
  assert.equal((await upload(new Uint8Array([255,216,255,0,1]))).status, 400);
  assert.equal((await upload(new Uint8Array(5 * 1024 * 1024 + 1))).status, 413);
  const saved = await upload(new Uint8Array(original));
  assert.equal(saved.status, 201, await saved.clone().text());
  const { hallPortraitUploadResponseSchema } = await import("@/lib/contracts/hall-of-fame");
  const { files: [ref] } = hallPortraitUploadResponseSchema.parse(await saved.json());
  assert.ok(ref.photoThumbKey && ref.previewUrl);
  const get = (url: string, cookie?: string, method = "GET", more?: Record<string, string>) =>
    apiRequest(url, { method, headers: { ...(cookie ? { cookie } : {}), ...more } });
  for (const method of ["GET", "HEAD"]) {
    assert.equal((await get(ref.previewUrl, undefined, method)).status, 401);
    for (const cookie of [studentCookie, supervisorCookie]) {
      const denied = await get(ref.previewUrl, cookie, method);
      assert.equal(denied.status, 403);
      assert.match(denied.headers.get("cache-control") ?? "", /private.*no-store/);
    }
    // 选图仅暂存，审核人无权预览未提交的照片。
    for (const cookie of [reviewerCookie, adminCookie]) {
      const previewed = await get(ref.previewUrl, cookie, method);
      assert.equal(previewed.status, 403);
      assert.match(previewed.headers.get("cache-control") ?? "", /private.*no-store/);
    }
  }
  const preview = await get(ref.previewUrl, ownerCookie);
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get("cache-control") ?? "", /private.*no-store/);
  const metadata = await sharp(Buffer.from(await preview.arrayBuffer())).metadata();
  assert.deepEqual([metadata.width, metadata.height, metadata.format], [240,320,"webp"]);
  assert.equal(metadata.exif, undefined);
  assert.equal(await getPublicAssetVersion(ref.photoKey), null);
  await pool.query("UPDATE hall_of_fame_entry SET status='candidate',pending_portrait_key=$2,pending_portrait_thumb_key=$3 WHERE id=$1",
    [entry.id, ref.photoKey, ref.photoThumbKey]);
  assert.equal(await getPublicAssetVersion(ref.photoKey), null);
  for (const cookie of [reviewerCookie, adminCookie]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await get(ref.previewUrl, cookie, method);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("cache-control") ?? "", /private.*no-store/);
    }
  }
  assert.equal((await get(ref.previewUrl, supervisorCookie)).status, 403);
  await pool.query("UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1", [reviewer]);
  assert.equal((await get(ref.previewUrl, reviewerCookie)).status, 403);
  await pool.query(`UPDATE hall_of_fame_entry SET status='active',public_consent_at=now(),portrait_key=$2,
    portrait_thumb_key=$3,pending_portrait_key=NULL,pending_portrait_thumb_key=NULL,revision=1 WHERE id=$1`,
    [entry.id, ref.photoKey, ref.photoThumbKey]);
  const version = await getPublicAssetVersion(ref.photoKey);
  assert.match(version ?? "", /^[a-f0-9]{64}$/);
  const url = `/api/portal/assets?key=${encodeURIComponent(ref.photoKey)}&version=${version}`;
  assert.equal((await get(url)).status, 200);
  await pool.query("UPDATE hall_of_fame_entry SET status='hidden',revision=2 WHERE id=$1", [entry.id]);
  assert.equal((await get(url, undefined, "GET", { "If-None-Match": "*" })).status, 404);
  assert.equal((await get(url, undefined, "HEAD")).status, 404);
});

test("hall of fame 191 candidate submission and activation keep photo, consent and revision in sync", async () => {
  const member = await piiOperator([]);
  const supervisor = await piiOperator([{ role: "supervisor" }]);
  const me = "/api/me/hall-of-fame";
  const admin = "/api/admin/hall-of-fame";
  const send = (route: string, cookie: string, body: object, method = "PUT") =>
    apiRequest(route, { method, body: JSON.stringify(body),
      headers: { cookie, origin, "x-csrf-token": csrf, "content-type": "application/json" } });
  assert.equal((await send(me, member.cookie, { tag: "合成标签" })).status, 403);
  const invited = await send(admin, adminCookie, {
    userId: member.id, level: 1, memberStatus: "serving",
    achievementYear: 2024, eventYear: 2025, inductionReason: "合成入选理由",
  }, "POST");
  assert.equal(invited.status, 201, await invited.clone().text());
  const id = (await invited.json()).data.id;
  const adminPath = `${admin}/${id}`;
  assert.equal((await send(adminPath, adminCookie, { status: "active", expectedRevision: 0, tag: "合成标签" })).status, 409);

  const original = await sharp({ create: { width: 128, height: 96, channels: 3, background: "#2c75a9" } }).png().toBuffer();
  const form = new FormData();
  form.set("scope", "hall_portrait");
  form.set("files", new File([new Uint8Array(original)], "synthetic.png", { type: "image/png" }));
  const uploaded = await apiRequest("/api/uploads", {
    method: "POST", body: form, headers: { cookie: member.cookie, origin, "x-csrf-token": csrf },
  });
  assert.equal(uploaded.status, 201, await uploaded.clone().text());
  const { adminHallOfFameEntryResponseSchema, adminHallOfFamePhotoRequestsResponseSchema,
    hallPortraitUploadResponseSchema, meHallOfFameResponseSchema } =
    await import("@/lib/contracts/hall-of-fame");
  const { files: [ref] } = hallPortraitUploadResponseSchema.parse(await uploaded.json());
  const profile = {
    displayName: "合成展示", displayGrade: "2025", displayCollege: "合成学院", displayMajor: "合成专业",
    tag: "合成标签", bio: "合成介绍", photoKey: ref.photoKey, photoThumbKey: ref.photoThumbKey, publicConsent: true, expectedRevision: 0,
  };
  assert.equal((await send(me, member.cookie, { ...profile, publicConsent: false })).status, 400);
  assert.equal((await send(me, member.cookie, { ...profile, photoKey: ref.photoKey.replace(member.id, studentId) })).status, 400);
  assert.equal((await send(me, member.cookie, { ...profile, userId: studentId })).status, 400);
  const submitted = await send(me, member.cookie, profile);
  assert.equal(submitted.status, 200, await submitted.clone().text());
  assert.deepEqual(await submitted.json(), { id, status: "candidate", revision: 1 });
  const meResponse = await apiRequest(me, { headers: { cookie: member.cookie } });
  assert.equal(meResponse.status, 200);
  const meEntry = meHallOfFameResponseSchema.parse(await meResponse.json()).entry;
  assert.equal(meEntry?.inductionReason, "合成入选理由");
  assert.equal(meEntry?.photoStatus, "pending");
  assert.ok(meEntry?.publicConsentAt);
  assert.equal((await apiRequest(`/api/profiles/${member.id}`)).status, 404);
  assert.equal((await send(adminPath, supervisor.cookie, { status: "active", expectedRevision: 1 })).status, 403);
  assert.equal((await send(adminPath, adminCookie, { status: "active", expectedRevision: 0 })).status, 409);
  // 两段式：首次照片必须先通过照片申请，成员才能发布。
  const pendingList = await apiRequest(`${admin}/photo-requests?status=pending&pageSize=10`, {
    headers: { cookie: adminCookie },
  });
  assert.equal(pendingList.status, 200);
  const pendingRequest = adminHallOfFamePhotoRequestsResponseSchema.parse(await pendingList.json()).data
    .find(item => item.entryId === id && item.status === "pending");
  assert.ok(pendingRequest);
  const photoApproved = await send(`${admin}/photo-requests/${pendingRequest.id}/review`, adminCookie,
    { action: "approve", expectedRevision: 1 }, "POST");
  assert.equal(photoApproved.status, 200, await photoApproved.clone().text());
  const activated = await send(adminPath, adminCookie, { status: "active", expectedRevision: 1 });
  assert.equal(activated.status, 200, await activated.clone().text());
  const data = adminHallOfFameEntryResponseSchema.parse(await activated.json()).data;
  assert.equal(data.revision, 2);
  assert.equal(data.photoStatus, "published");
  assert.ok(await getPublicAssetVersion(ref.photoKey));
  assert.equal((await send(me, member.cookie, { ...profile, expectedRevision: 2 })).status, 400);
  const edited = await send(me, member.cookie, { tag: "更新标签" });
  assert.equal(edited.status, 200, await edited.clone().text());
  assert.deepEqual(await edited.json(), { id, status: "active", revision: 3 });
  assert.equal((await pool.query('SELECT image FROM "user" WHERE id=$1', [member.id])).rows[0].image, null);
  // 两个事件在同一事务内写入，created_at 相同时按事件名称稳定排序。
  const audit = await pool.query("SELECT action, entry_user_id, xmin FROM hall_of_fame_audit_log WHERE entry_id=$1 ORDER BY created_at, action", [id]);
  assert.equal(audit.rows[1].xmin, audit.rows[2].xmin);
  assert.deepEqual(audit.rows.map(({action, entry_user_id}) => [action, entry_user_id]),
    ["invite", "photo_request", "submit", "photo_approve", "activate", "edit_own_bio"].map(action => [action, member.id]));
});

async function submittedHallPhotoFixture(reviewerCookie = adminCookie) {
  const member = await piiOperator([]);
  const admin = "/api/admin/hall-of-fame";
  const me = "/api/me/hall-of-fame";
  const call = (path: string, cookie: string, method = "GET", body?: object) =>
    apiRequest(path, { method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { origin, cookie, "x-csrf-token": csrf, "content-type": "application/json" } });
  const schema = await import("@/lib/contracts/hall-of-fame");
  const upload = async (background: string) => {
    const png = await sharp({ create: { width: 120, height: 160, channels: 3, background } }).png().toBuffer();
    const form = new FormData();
    form.set("scope", "hall_portrait");
    form.set("files", new File([new Uint8Array(png)], "fixture.png", { type: "image/png" }));
    const res = await apiRequest("/api/uploads", { method: "POST", body: form,
      headers: { origin, cookie: member.cookie, "x-csrf-token": csrf } });
    assert.equal(res.status, 201, await res.clone().text());
    return schema.hallPortraitUploadResponseSchema.parse(await res.json()).files[0];
  };
  const invitation = { userId: member.id, level: 1, memberStatus: "serving",
    achievementYear: 2024, eventYear: 2025, inductionReason: "合成邀请" };
  const invited = await call(admin, reviewerCookie, "POST", invitation);
  assert.equal(invited.status, 201);
  const { id } = (await invited.json()).data;
  const path = `${admin}/${id}`;
  assert.equal((await call(path, reviewerCookie, "DELETE", { expectedRevision: 0 })).status, 200);
  assert.equal((await call(path, reviewerCookie, "PUT", { action: "reinvite", expectedRevision: 1, invitation })).status, 200);
  const a = await upload("blue");
  const profile = { displayName: "合成展示", displayGrade: "2025", displayCollege: "合成学院", displayMajor: "合成专业",
    tag: "合成标签", bio: "合成介绍", publicConsent: true, expectedRevision: 2, photoKey: a.photoKey, photoThumbKey: a.photoThumbKey };
  const submit = (changes: object) => call(me, member.cookie, "PUT", { ...profile, ...changes });
  const submitted = await submit({});
  assert.equal(submitted.status, 200, await submitted.clone().text());
  return { member, admin, me, call, schema, upload, id, path, a, submit };
}

test("hall of fame candidate edits keep one current photo across review and publication", async () => {
  const reviewer = await piiOperator([{ role: "super_admin" }]);
  const { member, admin, me, call, schema, id, path, a } = await submittedHallPhotoFixture(reviewer.cookie);
  const read = async () => schema.meHallOfFameResponseSchema.parse(await (await call(me, member.cookie)).json()).entry!;
  const candidate = await read();
  const keepPhotoRequestId = candidate.currentPhotoRequestId;
  assert.ok(keepPhotoRequestId);
  const profile = {
    displayName: "合成展示", displayGrade: "2025", displayCollege: "合成学院", displayMajor: "合成专业",
    tag: "新标签", bio: "待审期间修改", publicConsent: true, expectedRevision: 3, keepPhotoRequestId,
  };
  const edit = (changes: object) => call(me, member.cookie, "PUT", { ...profile, ...changes });
  for (const invalid of [
    { publicConsent: false }, { expectedRevision: undefined }, { keepPhotoRequestId: undefined },
    { photoKey: a.photoKey }, { photoThumbKey: a.photoThumbKey }, { level: 2 },
  ]) assert.equal((await edit(invalid)).status, 400);
  const other = await submittedHallPhotoFixture(reviewer.cookie);
  const otherPhoto = (await (await call(me, other.member.cookie)).json()).entry.currentPhotoRequestId;
  assert.ok(otherPhoto && otherPhoto !== keepPhotoRequestId);
  assert.equal((await edit({ keepPhotoRequestId: otherPhoto })).status, 409);
  const results = await Promise.all([edit({}), edit({})]);
  assert.deepEqual(results.map(res => res.status).sort(), [200, 409]);
  const updated = await read();
  assert.deepEqual([updated.bio, updated.revision, updated.currentPhotoRequestId, updated.photoReviewStatus,
    updated.pendingPortraitPreviewUrl], [profile.bio, 4, keepPhotoRequestId, "pending", a.previewUrl]);
  const reviewPath = admin + "/photo-requests/" + keepPhotoRequestId + "/review";
  const approved = await call(reviewPath, reviewer.cookie, "POST", { action: "approve", expectedRevision: 3 });
  assert.equal(approved.status, 200, await approved.clone().text());
  const ready = await read();
  assert.deepEqual([ready.currentPhotoRequestId, ready.pendingPortraitPreviewUrl, ready.photoReviewStatus],
    [keepPhotoRequestId, a.previewUrl, "approved"]);
  assert.equal((await edit({ expectedRevision: 4, bio: "发布前修改" })).status, 200);
  const photos = await pool.query(
    "SELECT id,status,expected_revision,photo_key,photo_thumb_key FROM hall_of_fame_photo_request WHERE entry_id=$1", [id]);
  assert.deepEqual(photos.rows, [{ id: keepPhotoRequestId, status: "approved", expected_revision: 3,
    photo_key: a.photoKey, photo_thumb_key: a.photoThumbKey }]);
  assert.equal((await pool.query(
    "SELECT id FROM hall_of_fame_audit_log WHERE entry_id=$1 AND action='edit_candidate' AND photo_request_id=$2",
    [id, keepPhotoRequestId])).rowCount, 2);
  assert.equal(await getPublicAssetVersion(a.photoKey), null);
  assert.equal((await call(reviewPath, reviewer.cookie, "POST", { action: "undo_approve" })).status, 200);
  assert.equal((await read()).photoReviewStatus, "pending");
  assert.equal((await call(path, reviewer.cookie, "PUT", { status: "active", expectedRevision: 5 })).status, 409);
  assert.equal((await call(reviewPath, reviewer.cookie, "POST", { action: "approve", expectedRevision: 3 })).status, 200);
  assert.equal((await call(path, reviewer.cookie, "PUT", { status: "active", expectedRevision: 4 })).status, 409);
  assert.equal((await call(path, reviewer.cookie, "PUT", { status: "active", expectedRevision: 5 })).status, 200);
  const published = await read();
  assert.deepEqual([published.bio, published.status, published.currentPhotoRequestId], ["发布前修改", "active", undefined]);
  assert.ok(await getPublicAssetVersion(a.photoKey));
  assert.equal((await edit({ expectedRevision: 6 })).status, 400);
});

test("hall of fame candidate edits reject a stale photo even at the same member revision", async () => {
  const reviewer = await piiOperator([{ role: "super_admin" }]);
  const { member, admin, me, call, schema, id, upload, submit } = await submittedHallPhotoFixture(reviewer.cookie);
  const read = async () => schema.meHallOfFameResponseSchema.parse(await (await call(me, member.cookie)).json()).entry!;
  const { currentPhotoRequestId, revision } = await read();
  assert.ok(currentPhotoRequestId);
  const review = await call(admin + "/photo-requests/" + currentPhotoRequestId + "/review", reviewer.cookie,
    "POST", { action: "reject", expectedRevision: revision, reason: "请换一张清晰的照片" });
  assert.equal(review.status, 200, await review.clone().text());
  const rejected = await read();
  assert.deepEqual([rejected.currentPhotoRequestId, rejected.revision, rejected.photoReviewStatus],
    [undefined, revision, "rejected"]);
  const edit = (expectedRevision: number) => call(me, member.cookie, "PUT", {
    displayName: "合成展示", displayGrade: "2025", displayCollege: "合成学院", displayMajor: "合成专业",
    tag: "新标签", bio: "失效修改", publicConsent: true, expectedRevision, keepPhotoRequestId: currentPhotoRequestId,
  });
  assert.equal((await edit(3)).status, 409);
  const b = await upload("green");
  assert.equal((await submit({ expectedRevision: 3, photoKey: b.photoKey, photoThumbKey: b.photoThumbKey })).status, 200);
  assert.equal((await edit(4)).status, 409);
  const replaced = await read();
  assert.equal(replaced.pendingPortraitPreviewUrl, b.previewUrl);
  assert.notEqual(replaced.currentPhotoRequestId, currentPhotoRequestId);
  assert.equal((await pool.query("SELECT id FROM hall_of_fame_audit_log WHERE entry_id=$1 AND action='edit_candidate'",
    [id])).rowCount, 0);
});

test("hall of fame staged photos cannot replace the consented pair after reinvitation", async () => {
  const { member, admin, me, call, schema, upload, id, path, a, submit } = await submittedHallPhotoFixture();
  const snapshot = async () => ({
    entry: (await pool.query("SELECT * FROM hall_of_fame_entry WHERE id=$1", [id])).rows,
    photos: (await pool.query("SELECT * FROM hall_of_fame_photo_request WHERE entry_id=$1 ORDER BY id", [id])).rows,
    audit: (await pool.query("SELECT * FROM hall_of_fame_audit_log WHERE entry_id=$1 ORDER BY id", [id])).rows,
  });
  const before = await snapshot();
  assert.equal(before.photos.length, 1);
  const [pending] = before.photos;
  assert.deepEqual([pending.status, pending.expected_revision, pending.photo_key, pending.photo_thumb_key],
    ["pending", 3, a.photoKey, a.photoThumbKey]);
  const reviewPath = `${admin}/photo-requests/${pending.id}`;
  const bytes = async (url: string, cookie?: string) => {
    const res = await apiRequest(url, { headers: cookie ? { cookie } : {} });
    assert.equal(res.status, 200);
    return Buffer.from(await res.arrayBuffer());
  };
  assert.ok(a.previewUrl);
  const previewA = await bytes(a.previewUrl, member.cookie);
  const originalA = await bytes("/api/uploads?key=" + encodeURIComponent(a.photoKey), member.cookie);
  const b = await upload("red");
  assert.ok(b.previewUrl);
  const previewB = b.previewUrl;
  const assertUnchanged = async () => {
    assert.deepEqual(await snapshot(), before);
    const own = schema.meHallOfFameResponseSchema.parse(await (await call(me, member.cookie)).json()).entry;
    assert.equal(own?.pendingPortraitPreviewUrl, a.previewUrl);
    assert.deepEqual(await bytes(reviewPath + "/preview", adminCookie), previewA);
    assert.equal((await call(previewB, adminCookie)).status, 403);
  };
  await assertUnchanged(); // 旧标签页选图后直接关闭。
  const stale = { photoKey: b.photoKey, photoThumbKey: b.photoThumbKey };
  assert.equal((await submit({ ...stale, expectedRevision: 0 })).status, 409);
  await assertUnchanged();
  for (const expectedRevision of [undefined, null]) {
    assert.equal((await submit({ ...stale, expectedRevision })).status, 400);
  }
  assert.equal((await submit({ ...stale, expectedRevision: 3, publicConsent: false })).status, 400);
  assert.equal((await submit({ ...stale, expectedRevision: 3, photoThumbKey: a.photoThumbKey })).status, 400);
  const approve = (expectedRevision: number) =>
    call(reviewPath + "/review", adminCookie, "POST", { action: "approve", expectedRevision });
  assert.equal((await approve(0)).status, 409);
  await assertUnchanged();
  assert.equal((await approve(3)).status, 200);
  assert.equal((await call(path, adminCookie, "PUT", { status: "active", expectedRevision: 3 })).status, 200);
  const published = (await snapshot()).entry[0];
  assert.deepEqual([published.portrait_key, published.portrait_thumb_key], [a.photoKey, a.photoThumbKey]);
  for (const key of [a.photoKey, a.photoThumbKey]) {
    assert.ok(key);
    const version = await getPublicAssetVersion(key);
    assert.ok(version);
    const image = await bytes(`/api/portal/assets?key=${encodeURIComponent(key)}&version=${version}`);
    assert.ok(image.equals(key === a.photoKey ? originalA : previewA), "published bytes must match the submitted variant");
  }
  assert.equal(await getPublicAssetVersion(b.photoKey), null);
  assert.ok(b.photoThumbKey);
  assert.equal(await getPublicAssetVersion(b.photoThumbKey), null);
});

test("hall of fame resubmission binds each approval to the explicitly submitted pair", async () => {
  const { admin, call, upload, id, path, a, submit } = await submittedHallPhotoFixture();
  const request = async () => (await pool.query(
    "SELECT * FROM hall_of_fame_photo_request WHERE entry_id=$1 AND status='pending'", [id])).rows[0];
  const original = await request();
  const review = (requestId: string, expectedRevision: number) =>
    call(admin + "/photo-requests/" + requestId + "/review", adminCookie, "POST", { action: "approve", expectedRevision });
  const b = await upload("green");
  const replacement = { expectedRevision: 3, photoKey: b.photoKey, photoThumbKey: b.photoThumbKey };
  const results = await Promise.all([submit(replacement), submit(replacement)]);
  assert.deepEqual(results.map(item => item.status).sort(), [200, 409]);
  const next = await request();
  assert.notEqual(next.id, original.id);
  assert.equal((await review(original.id, 3)).status, 409);
  assert.equal((await review(next.id, 4)).status, 200);
  assert.equal((await submit({ expectedRevision: 4 })).status, 200);
  assert.equal((await call(path, adminCookie, "PUT", { status: "active", expectedRevision: 5 })).status, 409);
  const last = await request();
  assert.equal(last.photo_key, a.photoKey);
  assert.equal(last.photo_thumb_key, a.photoThumbKey);
  // 历史脏数据中审核申请与本人确认的照片不一致时，不能通过。
  await pool.query("UPDATE hall_of_fame_photo_request SET photo_key=$2,photo_thumb_key=$3 WHERE id=$1",
    [last.id, b.photoKey, b.photoThumbKey]);
  assert.equal((await review(last.id, 5)).status, 409);
});

test("hall of fame 192 concurrent edits and withdrawal preserve current records and history", async () => {
  const member = await piiOperator([]);
  const supervisor = await piiOperator([{ role: "supervisor" }]);
  const { rows: [entry] } = await pool.query(
    "INSERT INTO hall_of_fame_entry(user_id,tag,status) VALUES($1,'合成标签','active') RETURNING id", [member.id],
  );
  const path = `/api/admin/hall-of-fame/${entry.id}`;
  const call = (url: string, cookie: string, method = "GET", body?: object) =>
    apiRequest(url, { method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { origin, cookie, "x-csrf-token": csrf, "content-type": "application/json" } });
  const induction = {
    eventType: "inducted", fromLevel: null, toLevel: 1, achievementYear: 2024, eventYear: 2025,
    reason: "合成补录证据", expectedRevision: 0,
  };
  assert.equal((await call(`${path}/milestones`, supervisor.cookie, "POST", induction)).status, 403);
  assert.equal((await call(`${path}/milestones`, adminCookie, "POST", induction)).status, 400);
  const inducted = await call(`${path}/milestones`, adminCookie, "POST", { ...induction, memberStatus: "serving" });
  assert.equal(inducted.status, 201, await inducted.clone().text());
  assert.equal((await inducted.json()).data.revision, 1);
  // Promoted is enabled but only from the member's current level along a
  // configured direction; a stale fromLevel is rejected without changing state.
  const stalePromotion = { ...induction, eventType: "promoted", fromLevel: 2, toLevel: 3, expectedRevision: 1 };
  assert.equal((await call(`${path}/milestones`, adminCookie, "POST", stalePromotion)).status, 409);
  const edit = {
    expectedRevision: 1, displayName: "合成维护成员", memberStatus: "honorary",
    status: "active", displayOrder: 50, tag: "合成标签", bio: "合成简介",
    memberNumber: " 25-01-001 ", awardProject: "合成代表奖项",
  };
  assert.equal((await call(path, adminCookie, "PUT", { ...edit, level: 2 })).status, 400);
  assert.equal((await call(path, supervisor.cookie, "PUT", edit)).status, 403);
  const requests = await Promise.all([call(path, adminCookie, "PUT", edit), call(path, adminCookie, "PUT", edit)]);
  assert.deepEqual(requests.map(r => r.status).sort(), [200,409]);
  const { adminHallOfFameEntryResponseSchema, adminHallOfFameListResponseSchema } = await import("@/lib/contracts/hall-of-fame");
  const active = adminHallOfFameEntryResponseSchema.parse(await (await call(path, supervisor.cookie)).json()).data;
  assert.equal(active.revision, 2);
  assert.equal(active.level, 1);
  assert.equal(active.memberStatus, "honorary");
  assert.equal(active.memberNumber, "25-01-001");
  assert.equal(active.awardProject, "合成代表奖项");
  assert.equal((await call("/api/me/hall-of-fame", member.cookie, "PUT", {
    tag: "合成标签", expectedRevision: 2, memberNumber: "25-01-002",
  })).status, 400);
  assert.equal(active.milestones?.length, 1);
  const list = await call("/api/admin/hall-of-fame?level=1&memberStatus=honorary&status=active", supervisor.cookie);
  const filtered = adminHallOfFameListResponseSchema.parse(await list.json());
  assert.equal(filtered.permissions?.canManage, false);
  assert.ok(filtered.data.some(row => row.id === entry.id));
  assert.equal((await call(path, adminCookie, "DELETE")).status, 400);
  assert.equal((await call(path, adminCookie, "DELETE", { expectedRevision: 2 })).status, 409);
  assert.equal((await call("/api/me/hall-of-fame", member.cookie, "DELETE", { expectedRevision: 2 })).status, 409);
  const hidden = await call(path, adminCookie, "PUT", { ...edit, expectedRevision: 2, status: "hidden" });
  assert.equal(hidden.status, 200, await hidden.clone().text());
  assert.equal((await apiRequest(`/api/profiles/${member.id}`)).status, 404);
  assert.equal((await pool.query("SELECT id FROM hall_of_fame_milestone WHERE entry_id=$1", [entry.id])).rowCount, 1);
  assert.equal((await pool.query("SELECT id FROM hall_of_fame_audit_log WHERE entry_id=$1", [entry.id])).rowCount, 3);

  const invitee = await piiOperator([]);
  const invite = await call("/api/admin/hall-of-fame", adminCookie, "POST", {
    userId: invitee.id, level: 1, memberStatus: "serving", achievementYear: 2024, eventYear: 2025, inductionReason: "合成邀请",
  });
  assert.equal(invite.status, 201);
  const { data: newEntry } = await invite.json();
  assert.equal((await call("/api/me/hall-of-fame", invitee.cookie, "DELETE", { expectedRevision: 0 })).status, 200);
  assert.equal((await pool.query("SELECT status FROM hall_of_fame_entry WHERE id=$1", [newEntry.id])).rows[0].status, "hidden");
  assert.equal((await pool.query("SELECT id FROM hall_of_fame_milestone WHERE entry_id=$1", [newEntry.id])).rowCount, 1);

  const pendingUser = await piiOperator([]);
  const pending = await call("/api/admin/hall-of-fame", adminCookie, "POST", {
    userId: pendingUser.id, level: 3, memberStatus: "serving", achievementYear: 2024, eventYear: 2025, inductionReason: "合成调级",
  });
  assert.equal(pending.status, 201);
  const pendingId = (await pending.json()).data.id;
  const pendingPath = `/api/admin/hall-of-fame/${pendingId}`;
  await pool.query("UPDATE hall_of_fame_entry SET bio='旧轮简介', admin_bio='仅管理端的旧轮备注' WHERE id=$1", [pendingId]);
  assert.equal((await call(pendingPath, supervisor.cookie, "DELETE", { expectedRevision: 0 })).status, 403);
  assert.equal((await call(pendingPath, adminCookie, "DELETE")).status, 400);
  const adjusted = await call(`${pendingPath}/milestones`, adminCookie, "POST", {
    ...induction, eventType: "promoted", fromLevel: 3, toLevel: 2,
  });
  assert.equal(adjusted.status, 201, await adjusted.clone().text());
  assert.equal((await call(pendingPath, adminCookie, "DELETE", { expectedRevision: 0 })).status, 409);
  assert.equal((await call(pendingPath, adminCookie, "DELETE", { expectedRevision: 1 })).status, 200);
  const archived = (await (await call(pendingPath, adminCookie)).json()).data;
  assert.equal(archived.status, "hidden");
  assert.equal(archived.revision, 2);
  assert.equal(archived.milestones.length, 2);
  assert.equal((await call(`${pendingPath}/milestones`, adminCookie, "POST", {
    ...induction, eventType: "promoted", fromLevel: 2, toLevel: 1, expectedRevision: 2,
  })).status, 409);

  const reinvite = { action: "reinvite", expectedRevision: 2, invitation: {
    userId: pendingUser.id, level: 3, memberStatus: "honorary", achievementYear: 2024,
    eventYear: 2026, inductionReason: "重新核对邀请", memberNumber: "26-01-002",
  } };
  assert.equal(archived.canReinvite, true);
  assert.equal((await call(pendingPath, supervisor.cookie, "PUT", reinvite)).status, 403);
  assert.equal((await call(pendingPath, adminCookie, "PUT", reinvite)).status, 200);
  assert.equal((await call(pendingPath, adminCookie, "PUT", reinvite)).status, 409);
  const ownPath = "/api/me/hall-of-fame";
  const readOwn = async () => (await (await call(ownPath, pendingUser.cookie)).json()).entry;
  const beforeStale = await readOwn();
  assert.equal(beforeStale.eventYear, 2026);
  assert.equal(beforeStale.bio, "");
  assert.doesNotMatch(JSON.stringify(beforeStale), /旧轮简介|仅管理端的旧轮备注|26-01-002/);
  assert.equal((await call(ownPath, pendingUser.cookie, "DELETE", { expectedRevision: null })).status, 400);
  assert.equal((await call(ownPath, pendingUser.cookie, "DELETE")).status, 400);
  assert.equal((await call(ownPath, pendingUser.cookie, "DELETE", { expectedRevision: 0 })).status, 409);
  assert.deepEqual(await readOwn(), beforeStale);
  const correction = { action: "correctLevel", toLevel: 1, expectedRevision: 3 };
  assert.equal((await call(pendingPath, supervisor.cookie, "PUT", correction)).status, 403);
  assert.equal((await call(pendingPath, adminCookie, "PUT", { ...correction, status: "active" })).status, 400);
  assert.equal((await call(pendingPath, adminCookie, "PUT", correction)).status, 200);
  const corrected = (await (await call(pendingPath, adminCookie)).json()).data;
  assert.equal(corrected.level, 1);
  assert.equal(corrected.status, "invited");
  assert.equal(corrected.milestones.length, 3);
  assert.equal(corrected.adminBio, "仅管理端的旧轮备注");
  assert.equal(corrected.memberNumber, "26-01-002");
  assert.deepEqual(corrected.milestones.filter((m: { eventType: string }) => m.eventType === "inducted")
    .map((m: { eventYear: number }) => m.eventYear).sort(), [2025, 2026]);
  assert.equal(corrected.milestones.find((m: { reason: string }) => m.reason === "重新核对邀请").toLevel, 1);
  assert.equal((await (await call("/api/me/hall-of-fame", pendingUser.cookie)).json()).entry.inductionReason, "重新核对邀请");

  // Legacy invitation has no milestone, but its append-only audit still references
  // the entry. A hard delete would violate the audit trigger's FK protection.
  const legacyUser = await piiOperator([]);
  const legacy = await call("/api/admin/hall-of-fame", adminCookie, "POST", {
    email: `${legacyUser.id}@example.invalid`, tag: "旧版合成邀请",
  });
  assert.equal(legacy.status, 201, await legacy.clone().text());
  const { data: legacyEntry } = await legacy.json();
  const withdrawn = await call("/api/me/hall-of-fame", legacyUser.cookie, "DELETE", { expectedRevision: 0 });
  assert.equal(withdrawn.status, 200, await withdrawn.clone().text());
  assert.deepEqual((await pool.query("SELECT status,revision FROM hall_of_fame_entry WHERE id=$1", [legacyEntry.id])).rows[0],
    { status: "hidden", revision: 1 });
  assert.deepEqual((await pool.query("SELECT action FROM hall_of_fame_audit_log WHERE entry_id=$1 ORDER BY created_at", [legacyEntry.id]))
    .rows.map(row => row.action), ["invite", "withdraw"]);
});

test("hall of fame 193 directory keeps three full groups and revalidates public edits", async () => {
  const path = "/api/hall-of-fame";
  for (const query of ["?view=other", "?view=level&level=01", "?view=names&level=1", "?view=names&view=level"]) {
    assert.equal((await apiRequest(path + query)).status, 400);
  }
  if (process.env.HALL_OF_FAME_LEVELS_ENABLED !== "1") {
    assert.equal((await apiRequest(path + "?view=names")).status, 503);
    assert.equal((await apiRequest(path)).status, 200);
    return;
  }
  const ids = Array.from({ length: 23 }, () => randomUUID());
  for (const [index, id] of ids.entries()) {
    await pool.query('INSERT INTO "user"(id,name,email,college) VALUES($1,$2,$3,$4)',
      [id, "合成账号姓名", `${id}@example.invalid`, "合成账号学院"]);
    await pool.query(`INSERT INTO hall_of_fame_entry(user_id,tag,status,level,member_status,display_name,display_grade,
      display_college,display_major,public_consent_at,display_order) VALUES($1,'合成标签','active',2,$2,$3,'2025','合成展示学院','合成专业',now(),0)`,
      [id, index % 2 ? "honorary" : "serving", index < 2 ? "合成同名" : `合成名单${index}`]);
  }
  const schemas = await import("@/lib/contracts/hall-of-fame");
  const namesPath = path + "?view=names";
  const levelPath = path + "?view=level&level=2";
  const names = async () => {
    const response = await apiRequest(namesPath);
    assert.equal(response.status, 200, await response.clone().text());
    return schemas.publicHallOfFameNamesOverviewSchema.parse(await response.json());
  };
  // Inspect the actual wire response before parsing can strip private fields.
  const publicPayload = async (url: string) => {
    const response = await apiRequest(url);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.doesNotMatch(JSON.stringify(payload), /"memberNumber"|"member_number"|25-01-003/);
    return payload;
  };
  const level = async () => schemas.publicHallOfFameLevelDetailSchema.parse(await publicPayload(levelPath));
  const overview = await names();
  assert.deepEqual(overview.levels.map(group => group.level), [1,2,3]);
  assert.equal(overview.levels[1].totalCount, 23);
  assert.equal(overview.levels[2].totalCount, 0);
  assert.deepEqual((await level()).counts, { total: 23, serving: 12, honorary: 11 });
  assert.match(JSON.stringify(overview), /合成同名/);
  assert.doesNotMatch(JSON.stringify(overview), /合成标签|example.invalid|portrait/);
  assert.deepEqual((await names()).levels[1].members.map(m => m.id), overview.levels[1].members.map(m => m.id));
  const member = ids[0];
  const { rows: [{ id }] } = await pool.query("SELECT id FROM hall_of_fame_entry WHERE user_id=$1", [member]);
  await pool.query(`INSERT INTO hall_of_fame_milestone(entry_id,event_type,from_level,to_level,achievement_year,event_year,reason)
    VALUES($1,'inducted',NULL,1,2023,2024,'合成履历一'),($1,'promoted',1,2,2024,2025,'合成历史晋级')`, [id]);
  await pool.query("UPDATE hall_of_fame_entry SET member_number='25-01-003',award_project='合成公开项目' WHERE id=$1", [id]);
  const profilePath = `/api/profiles/${member}`;
  const profile = schemas.publicProfileResponseSchema.parse(await publicPayload(profilePath)).profile;
  assert.equal(profile.college, "合成展示学院");
  assert.equal(profile.hallOfFame.milestones?.length, 2);
  const publicCard = (await level()).members.find(item => item.userId === member);
  assert.equal(publicCard?.awardProject, "合成公开项目");
  if (webDirectory) {
    const wall = await request("/hall-of-fame");
    assert.equal(wall.status, 200);
    const wallHtml = await wall.text();
    assert.match(wallHtml, /地英/);
    assert.doesNotMatch(wallHtml, /25-01-003/);
    assert.match(wallHtml, /合成公开项目/);
    const detail = await request(`/hall-of-fame/people/${member}`);
    assert.equal(detail.status, 200);
    const detailHtml = await detail.text();
    assert.match(detailHtml, /合成公开项目/);
    assert.doesNotMatch(detailHtml, /25-01-003/);
  }
  const defaultEntry = schemas.hallOfFameEntriesResponseSchema.parse(await publicPayload(path))
    .entries.find(item => item.userId === member);
  assert.equal(defaultEntry?.userName, profile.name);
  assert.equal(defaultEntry?.college, profile.college);
  assert.equal((await level()).counts.total, 23);
  await pool.query("UPDATE hall_of_fame_entry SET display_name='合成新名称',member_status='honorary',revision=1 WHERE id=$1", [id]);
  assert.equal((await names()).levels[1].members.find(m => m.userId === member)?.displayName, "合成新名称");
  assert.deepEqual((await level()).counts, { total: 23, serving: 11, honorary: 12 });
  await pool.query("INSERT INTO user_profile(user_id,public_show_college_major,public_show_titles) VALUES($1,false,false)", [member]);
  const privateProfile = schemas.publicProfileResponseSchema.parse(await publicPayload(profilePath)).profile;
  assert.equal(privateProfile.college, null);
  assert.equal(privateProfile.hallOfFame.tag, "");
  assert.equal((await level()).members.find(m => m.userId === member)?.displayCollege, null);
  await pool.query("UPDATE hall_of_fame_entry SET status='hidden' WHERE id=$1", [id]);
  assert.equal((await apiRequest(profilePath)).status, 404);
  assert.equal((await names()).levels[1].totalCount, 22);
  if (webDirectory) {
    assert.equal((await request(`/hall-of-fame/people/${member}`)).status, 404);
  }
  const legacy = await piiOperator([]);
  await pool.query("INSERT INTO hall_of_fame_entry(user_id,tag,status) VALUES($1,'旧成员','active')", [legacy.id]);
  assert.equal((await apiRequest(namesPath)).status, 503);
  const list = schemas.hallOfFameEntriesResponseSchema.parse(await (await apiRequest(path)).json());
  assert.ok(list.entries.some(entry => entry.userId === legacy.id));
});

test("hall of fame 194 private photo review protects ownership, current revision and a single decision", async () => {
  const member = await piiOperator([]);
  const supervisor = await piiOperator([{ role: "supervisor" }]);
  const reviewer = await piiOperator([{ role: "temporary_admin", expiresAt: new Date(Date.now() + 60 * 60_000) }]);
  const secondReviewer = await piiOperator([{ role: "super_admin" }]);
  const me = "/api/me/hall-of-fame/photo-requests";
  const admin = "/api/admin/hall-of-fame/photo-requests";
  const call = (path: string, cookie: string, method = "GET", body?: object) =>
    apiRequest(path, { method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { origin, cookie, "x-csrf-token": csrf, "content-type": "application/json" } });
  const schema = await import("@/lib/contracts/hall-of-fame");
  const upload = async (color: string) => {
    const png = await sharp({ create: { width: 100, height: 60, channels: 3, background: color } }).png().toBuffer();
    const form = new FormData();
    form.set("scope", "hall_portrait");
    form.set("files", new File([new Uint8Array(png)], "fixture.png", { type: "image/png" }));
    const result = await apiRequest("/api/uploads", { method: "POST", body: form,
      headers: { origin, cookie: member.cookie, "x-csrf-token": csrf } });
    assert.equal(result.status, 201, await result.clone().text());
    const { files: [ref] } = schema.hallPortraitUploadResponseSchema.parse(await result.json());
    return { photoKey: ref.photoKey, photoThumbKey: ref.photoThumbKey };
  };
  const { rows: [entry] } = await pool.query(`INSERT INTO hall_of_fame_entry(user_id,tag,status,level,member_status,display_name,
    public_consent_at,revision) VALUES($1,'合成标签','active',1,'serving','合成展示名',now(),1) RETURNING id`, [member.id]);
  const old = await upload("#285a90");
  const replacement = await upload("#3b5460");
  await pool.query("UPDATE hall_of_fame_entry SET portrait_key=$2,portrait_thumb_key=$3 WHERE id=$1", [entry.id, old.photoKey, old.photoThumbKey]);
  const body = { ...replacement, expectedRevision: 1 };
  assert.equal((await call(me, studentCookie, "POST", body)).status, 403);
  assert.equal((await call(me, member.cookie, "POST", { ...body, expectedRevision: 0 })).status, 409);
  assert.equal((await pool.query("SELECT id FROM hall_of_fame_photo_request WHERE entry_id=$1", [entry.id])).rowCount, 0);
  const applications = await Promise.all([call(me, member.cookie, "POST", body), call(me, member.cookie, "POST", body)]);
  // 只有明确提交才建申请，同一对照片的重复 POST 幂等返回同一条申请。
  assert.deepEqual(applications.map(item => item.status), [201, 201]);
  const created = await Promise.all(applications.map(async item =>
    schema.meHallOfFamePhotoRequestCreateResponseSchema.parse(await item.json()).data));
  assert.equal(created[0].id, created[1].id);
  const pending = created[0];
  await upload("#ee5522");
  assert.deepEqual((await pool.query("SELECT photo_key, photo_thumb_key FROM hall_of_fame_photo_request WHERE id=$1", [pending.id])).rows,
    [{ photo_key: replacement.photoKey, photo_thumb_key: replacement.photoThumbKey }]);
  const pendingCount = await pool.query(
    "SELECT count(*)::int AS n FROM hall_of_fame_photo_request WHERE entry_id=$1 AND status='pending'", [entry.id],
  );
  assert.equal(pendingCount.rows[0].n, 1);
  assert.equal(await getPublicAssetVersion(replacement.photoKey), null);
  assert.equal((await call(`${me}/${pending.id}`, studentCookie, "DELETE")).status, 404);
  const preview = `${admin}/${pending.id}/preview`;
  assert.equal((await call(preview, supervisor.cookie)).status, 403);
  const image = await call(preview, reviewer.cookie);
  assert.equal(image.status, 200, await image.clone().text());
  assert.match(image.headers.get("cache-control") ?? "", /private.*no-store/);
  const listing = await call(admin + "?status=pending&pageSize=1", supervisor.cookie);
  const list = schema.adminHallOfFamePhotoRequestsResponseSchema.parse(await listing.json());
  assert.equal(list.permissions?.canViewPreview, false);
  assert.equal(list.data[0]?.previewUrl, null);
  const review = `${admin}/${pending.id}/review`;
  assert.equal((await call(review, supervisor.cookie, "POST", { action: "approve", expectedRevision: 1 })).status, 403);
  await pool.query("UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1", [reviewer.id]);
  assert.equal((await call(preview, reviewer.cookie)).status, 403);
  await pool.query("UPDATE hall_of_fame_entry SET revision=2 WHERE id=$1", [entry.id]);
  assert.equal((await call(review, adminCookie, "POST", { action: "approve", expectedRevision: 1 })).status, 409);
  assert.ok(await getPublicAssetVersion(old.photoKey));
  const denied = await call(review, adminCookie, "POST", { action: "reject", expectedRevision: 2, reason: "合成驳回原因" });
  assert.equal(denied.status, 200, await denied.clone().text());
  assert.equal(schema.adminHallOfFamePhotoReviewResponseSchema.parse(await denied.json()).data.request.status, "rejected");
  const selfList = schema.meHallOfFamePhotoRequestsResponseSchema.parse(await (await call(me, member.cookie)).json());
  assert.equal(selfList.requests[0]?.rejectionReason, "合成驳回原因");
  const nextResponse = await call(me, member.cookie, "POST", { ...body, expectedRevision: 2 });
  assert.equal(nextResponse.status, 201, await nextResponse.clone().text());
  const next = schema.meHallOfFamePhotoRequestCreateResponseSchema.parse(await nextResponse.json()).data;
  const oldVersion = await getPublicAssetVersion(old.photoKey);
  const oldUrl = `/api/portal/assets?key=${encodeURIComponent(old.photoKey)}&version=${oldVersion}`;
  const approval = { action: "approve", expectedRevision: 2 };
  const reviews = await Promise.all([
    call(`${admin}/${next.id}/review`, adminCookie, "POST", approval),
    call(`${admin}/${next.id}/review`, secondReviewer.cookie, "POST", approval),
  ]);
  assert.deepEqual(reviews.map(item => item.status).sort(), [200,409]);
  assert.equal((await call(`${me}/${next.id}`, member.cookie, "DELETE")).status, 409);
  assert.ok(await getPublicAssetVersion(replacement.photoKey));
  assert.equal((await apiRequest(oldUrl, { headers: { "if-none-match": "*" } })).status, 404);
  assert.equal((await pool.query("SELECT id FROM hall_of_fame_audit_log WHERE photo_request_id=$1 AND action='photo_approve'", [next.id])).rowCount, 1);
  const finalPhoto = await upload("#26643b");
  const again = await call(me, member.cookie, "POST", { ...finalPhoto, expectedRevision: 3 });
  assert.equal(again.status, 201, await again.clone().text());
  const { data: last } = schema.meHallOfFamePhotoRequestCreateResponseSchema.parse(await again.json());
  const boundary = await Promise.all([
    call(`${admin}/${last.id}/review`, adminCookie, "POST", { action: "approve", expectedRevision: 3 }),
    call(`${me}/${last.id}`, member.cookie, "DELETE"),
  ]);
  assert.deepEqual(boundary.map(result => result.status).sort(), [200,409]);
  const finalStatus = (await pool.query("SELECT status FROM hall_of_fame_photo_request WHERE id=$1", [last.id])).rows[0].status;
  assert.equal(finalStatus, boundary[0].status === 200 ? "approved" : "withdrawn");
  assert.equal(Boolean(await getPublicAssetVersion(finalPhoto.photoKey)), finalStatus === "approved");
});

test("homepage after writes retain concurrent identity and occurrence time without blocking the response", async () => {
  const initialRequestAt = new Date();
  assert.equal((await apiRequest("/api/homepage")).status,200);
  // The initial view_home write is asynchronous; wait for it before measuring the three concurrent
  // requests, otherwise it can land after startedAt and appear as a fourth row.
  for (let attempt=0;attempt<50;attempt++) {
    const { rows } = await pool.query("SELECT 1 FROM event_log WHERE event_type='view_home' AND user_id IS NULL AND source_page='/api/homepage' AND created_at >= $1", [initialRequestAt]);
    if (rows.length) break;
    await delay(50);
  }
  await pool.query(`CREATE FUNCTION perf_delay_home_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='view_home' THEN PERFORM pg_sleep(1.2); END IF; RETURN NEW; END $$`);
  await pool.query("CREATE TRIGGER perf_delay_home_event BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION perf_delay_home_event()");
  try {
    const startedAt=new Date();
    const responses=await Promise.all(["",studentCookie,adminCookie].map(async cookie=>{
      const started=performance.now();
      const response=await apiRequest("/api/homepage",{headers:cookie?{cookie}:undefined});
      assert.equal(response.status,200);
      const payload=await response.json();
      const ms=performance.now()-started;
      assert.ok(ms<1100,`slow insert leaked into response: ${ms} ms`);
      assert.ok(Array.isArray(payload.featuredCompetitions));
      return {ms,completedAt:new Date()};
    }));
    let rows: {user_id:string|null;source_page:string;metadata_json:{featuredCompetitionCount:number};created_at:Date}[]=[];
    for(let attempt=0;attempt<80;attempt++) {
      rows=(await pool.query("SELECT user_id,source_page,metadata_json,created_at FROM event_log WHERE event_type='view_home' AND created_at >= $1 ORDER BY created_at",[startedAt])).rows;
      if(rows.length===3)break;
      await delay(100);
    }
    assert.equal(rows.length,3);
    assert.deepEqual(rows.map(row=>row.user_id).sort(),[null,studentId,adminId].sort());
    assert.ok(rows.every(row=>row.source_page==="/api/homepage" && typeof row.metadata_json.featuredCompetitionCount==="number"));
    assert.ok(rows.every(row=>row.created_at<=responses.reduce((a,b)=>a.completedAt>b.completedAt?a:b).completedAt));
  } finally {
    await pool.query("DROP TRIGGER perf_delay_home_event ON event_log");
    await pool.query("DROP FUNCTION perf_delay_home_event()");
  }
});

test("homepage after write failures are logged and do not fail the response", async () => {
  await pool.query(`CREATE FUNCTION perf_fail_home_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='view_home' THEN RAISE EXCEPTION 'synthetic homepage event failure'; END IF; RETURN NEW; END $$`);
  await pool.query("CREATE TRIGGER perf_fail_home_event BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION perf_fail_home_event()");
  // Exercise a full rolling diagnostic buffer; its offsets are not stable.
  serverOutput = "x".repeat(6000);
  let failureOutput = "";
  const collectFailure = (data: Buffer) => { failureOutput += String(data); };
  child!.stderr!.on("data", collectFailure);
  try {
    const response=await apiRequest("/api/homepage",{headers:{cookie:studentCookie}});
    assert.equal(response.status,200);await response.json();
    for(let attempt=0;attempt<50;attempt++) {if(failureOutput.includes("[observability] write event log failed:"))break;await delay(100);}
    assert.ok(failureOutput.includes("[observability] write event log failed:"));
  } finally {
    child!.stderr!.off("data", collectFailure);
    await pool.query("DROP TRIGGER perf_fail_home_event ON event_log");
    await pool.query("DROP FUNCTION perf_fail_home_event()");
  }
});

test("API service identity precedes business access, and Web overrides browser credentials", async () => {
  const headers = { "x-forwarded-host": new URL(origin).host, "x-forwarded-proto": "http", "x-forwarded-for": "127.0.0.1", cookie: adminCookie };
  for (const authorization of ["", "Bearer attacker", "Bearer " + "d".repeat(64)]) {
    const denied = await fetch(apiOrigin + "/api/me/session", { headers: { ...headers, authorization } });
    assert.equal(denied.status, 403); assertSecurity(denied, true);
    assert.equal((await denied.json()).code, "UNTRUSTED_SERVICE");
  }
  assert.equal((await fetch(apiOrigin + "/api/health")).status, 200);
  assert.equal((await apiRequest("/api/me/session", {headers:{cookie:adminCookie}})).status, 200);
  if (webDirectory) assert.equal((await request("/api/me/session", {headers:{cookie:adminCookie, authorization:"Bearer attacker"}})).status, 200);
  for (const route of ["/api/admin/analytics/schema", "/api/admin/analytics/sql/run", "/api/admin/analytics/sql/validate"]) {
    assert.equal((await apiRequest(route, {method:route.endsWith("schema")?"GET":"POST",headers:{origin,cookie:adminCookie,"x-csrf-token":csrf},body:route.endsWith("schema")?undefined:"{}"})).status,404);
  }
});

test("browser BFF denies JSON exports, SQL and unknown methods while competition pages stay bounded", async t => {
  if (!webDirectory) { t.skip("Requires the paired Web runtime"); return; }
  const paths = ["/api/competitions", "/api/homepage", "/api/portal/competitions/id", "/api/awards", "/api/hall-of-fame", "/api/profiles/id", "/api/clubs/id", "/api/questions", "/api/questions/id", "/api/notices", "/api/notices/draft", "/api/notices/published/1", "/api/notices/published-extra", "/api/admin/analytics/schema", "/api/admin/analytics/sql/run", "/api/admin/analytics/sql/validate", "/api/admin/unknown", "/api/auth/unknown"];
  for (const path of paths) for (const browserOrigin of [origin, previewOrigin]) {
    const denied=await fetch(browserOrigin+path,{headers:{cookie:adminCookie}});
    assert.equal(denied.status,404,path); assertSecurity(denied,true);
  }
  // The paired Web explicitly exposes only published notices to its client-side notification UI.
  const published = randomUUID(), draft = randomUUID();
  await pool.query(`INSERT INTO competition_notice(id,title,content,status,created_by)
    VALUES($1::uuid,$1::text,'公开通知正文','published',$3),($2::uuid,$2::text,'私有草稿正文','draft',$3)`, [published, draft, adminId]);
  try {
    for (const browserOrigin of [origin, previewOrigin]) {
      const response = await fetch(browserOrigin + '/api/notices/published?limit=20', { headers: { cookie: adminCookie } });
      assert.equal(response.status, 200);
      assertSecurity(response);
      assert.equal(response.headers.get('set-cookie'), null);
      const data = await response.json();
      assert.ok(data.notices.some((row: { id: string }) => row.id === published));
      assert.ok(!JSON.stringify(data).includes(draft));
      for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
        assert.equal((await fetch(browserOrigin + '/api/notices/published', { method })).status, 404);
      }
    }
  } finally { await pool.query('DELETE FROM competition_notice WHERE id IN ($1,$2)', [published, draft]); }
  assert.equal((await request("/api/applications")).status,404);
  assert.equal((await request("/api/admin/security/situation/live",{method:"OPTIONS"})).status,404);
  const prefix="ssr-bounded-"+randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status,competition_year,registration_start_at) SELECT gen_random_uuid(),$1||'-'||n,$1||'-'||lpad(n::text,3,'0'),'合成','摘要','学院','upcoming',2026,'2026-01-01'::timestamptz+n*interval '1 day' FROM generate_series(0,64) n",[prefix]);
  for (const row of (await pool.query("SELECT id,title,category,department FROM competition WHERE search_text IS NULL")).rows) {
    await pool.query("UPDATE competition SET search_text=$1 WHERE id=$2", [makeSearchProjection({ title: row.title, category: row.category, department: row.department }), row.id]);
  }
  try {
    const url="/competitions?keyword="+prefix+"&year=2026&status=upcoming&page=2&pageSize=30";
    const response=await request(url); assert.equal(response.status,200);
    const html=await response.text();
    const data=await (await apiRequest("/api/competitions?keyword="+prefix+"&year=2026&status=upcoming&limit=30&offset=30&sort=registration")).json();
    assert.equal(data.competitions.length,30); assert.equal(data.total,65);
    for(const row of data.competitions) assert.ok(html.includes(row.title),row.title);
    assert.ok(!html.includes(prefix+"-064")); assert.ok(!html.includes(prefix+"-000"));
    assert.ok(!html.includes(serviceToken));
    assert.equal((await request("/api/me/competition-options")).status,401);
    const options=await request("/api/me/competition-options?keyword="+prefix,{headers:{cookie:studentCookie}});
    const choices=(await options.json()).competitions;
    assert.equal(options.status,200); assert.equal(choices.length,20);
    assert.ok(choices.every((row:object)=>Object.keys(row).sort().join(",")==="id,title"));
  } finally { await pool.query("DELETE FROM competition WHERE slug LIKE $1",[prefix+"%"]); }
});

test("actual search HTTP strictly validates parameters and retains literal/hidden/empty-page semantics", async () => {
  const title = "ＣＵＭＣＭ C++ 100%_!";
  const id = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status,competition_year,search_text) VALUES($1,$2,$3,'synthetic','synthetic','学院','upcoming',9992,$4)",
    [id, id, title, makeSearchProjection({ title, category: "synthetic", department: "学院" })]);
  const query = new URLSearchParams({ search: "1", q: "C++ 100%_!", year: "9992" });
  const response = await apiRequest("/api/competitions?" + query);
  assert.equal(response.status, 200); assertSecurity(response, true);
  const result = await response.json();
  assert.equal(result.total, 1); assert.equal(result.items[0].item.id, id);
  assert.ok(!JSON.stringify(result).includes("search_text"));
  query.set("page", "2");
  const empty = await (await apiRequest("/api/competitions?" + query)).json();
  assert.equal(empty.total, 1); assert.deepEqual(empty.items, []);
  for (const invalid of [...(testRegexEnabled ? [] : ["mode=regex"]), "mode=bad", "page=1&page=2", "page=1.5", "pageSize=51", "q=a&keyword=b", "status=draft", "field=password_hash"]) {
    const denied = await apiRequest("/api/competitions?search=1&" + invalid);
    assert.equal(denied.status, 400, invalid); assertSecurity(denied, true);
  }
  await pool.query("UPDATE competition SET status='draft' WHERE id=$1", [id]);
  query.delete("page");
  const hidden = await (await apiRequest("/api/competitions?" + query)).json();
  assert.equal(hidden.total, 0); assert.ok(!hidden.years.some((year: {year: number}) => year.year === 9992));
});
function assertSecurity(response: Response, privateResponse = false) {
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("strict-transport-security"), "max-age=63072000; includeSubDomains; preload");
  assert.ok(response.headers.get("content-security-policy")?.includes("frame-ancestors 'none'"));
  assert.ok(!response.headers.get("content-security-policy")?.includes("'unsafe-eval'"));
  assert.equal(response.headers.get("x-powered-by"), null);
  if (privateResponse) {
    const cache = response.headers.get("cache-control") ?? "";
    assert.ok(cache.includes("private") && cache.includes("no-store") && cache.includes("max-age=0"));
  }
}

test("only the confirmed session and authorized user page expose display student numbers", async () => {
  const account = await piiOperator([{ role: "super_admin" }, { role: "student_user" }]);
  const email = account.id + "@example.invalid";
  const session = () => request("/api/me/session", { headers: { cookie: account.cookie } });
  const list = (cookie = adminCookie) => request("/api/admin/users?q=" + encodeURIComponent(email), { headers: { cookie } });
  async function check(expected: string | null) {
    const own = await session();
    const page = await list();
    assert.equal(own.status, 200); assertSecurity(own, true);
    assert.equal(page.status, 200); assertSecurity(page, true);
    const { users } = await page.json();
    assert.equal(users.length, 1);
    assert.equal(users[0].id, account.id);
    assert.notEqual(users[0].email, email);
    for (const user of [(await own.json()).user, users[0]]) {
      assert.equal(user.studentNo, expected);
      assert.doesNotMatch(JSON.stringify(user), /studentNoCiphertext|studentNoHash|analyticsStudentKind|shadow-/);
    }
  }
  await check(null);
  await pool.query(`UPDATE "user" SET analytics_student_kind='student', student_no='Old000001' WHERE id=$1`, [account.id]);
  await check("Old000001");
  const headers = { origin, cookie: account.cookie, "x-csrf-token": csrf, "content-type": "application/json" };
  const saved = await request("/api/me/profile", { method: "PUT", headers, body: JSON.stringify({ studentNo: "New000002" }) });
  assert.equal(saved.status, 200);
  await check("New000002");
  const denied = await list(studentCookie);
  assert.equal(denied.status, 403); assertSecurity(denied, true);
  assert.doesNotMatch(await denied.text(), /New000002/);
  const supervisor = await piiOperator([{ role: "supervisor" }]);
  const restricted = await (await list(supervisor.cookie)).json();
  assert.equal(restricted.permissions.canSearchExactEmail, false);
  assert.equal(restricted.total, 0);
  const auth = await request("/api/auth/session", { headers });
  assert.equal(auth.status, 200);
  assert.doesNotMatch(await auth.text(), /studentNo|New000002/);
  await pool.query(`UPDATE "user" SET analytics_student_kind='teacher' WHERE id=$1`, [account.id]);
  await check(null);
  await pool.query(`UPDATE "user" SET analytics_student_kind='student', student_no='Old000001', student_no_ciphertext='broken' WHERE id=$1`, [account.id]);
  await check(null);
  await pool.query(`UPDATE "user" SET student_no='shadow-123456789', student_no_ciphertext=NULL WHERE id=$1`, [account.id]);
  await check(null);
});

test("actual HTTP success and auth denial retain headers; legacy pages belong only to Web", async () => {
  const session = await request("/api/me/session", { headers: { cookie: adminCookie } });
  assert.equal(session.status, 200); assertSecurity(session, true);
  assert.equal((await session.json()).user.role, "super_admin");
  const denied = await request("/api/me/session");
  assert.equal(denied.status, 401); assertSecurity(denied, true);
  const deniedNotices = await request("/api/admin/notices");
  assert.equal(deniedNotices.status, 401); assertSecurity(deniedNotices, true);
  const invalidNoticeId = await request("/api/admin/notices?id=invalid", { headers: { cookie: adminCookie } });
  assert.equal(invalidNoticeId.status, 400); assertSecurity(invalidNoticeId, true);
  for (const route of ["/", "/login", "/register", "/competitions", "/me", "/admin"]) {
    const removed = await fetch(apiOrigin + route, { redirect: "manual" });
    assert.equal(removed.status, 404);
    assert.equal(removed.headers.get("location"), null);
    assert.equal(removed.headers.get("set-cookie"), null);
  }
  if (webDirectory) {
    const redirect = await request("/login");
    assert.equal(redirect.status, 307); assertSecurity(redirect, true);
    // Next 16.3 emits relative same-origin Location headers; resolve as a browser does.
    assert.equal(new URL(redirect.headers.get("location")!, origin).pathname, "/sign-in");
    assert.ok(redirect.headers.get("set-cookie")?.includes("competition_csrf_token="));
  }
});

test("actual guard origin, token, authentication, permission and handler failures retain headers", async () => {
  const cases: Array<[number, HeadersInit, string?]> = [
    [403, { origin: "https://foreign.invalid", cookie: adminCookie, "x-csrf-token": csrf }],
    [403, { origin, cookie: adminCookie }],
    [401, { origin, cookie: `competition_csrf_token=${csrf}`, "x-csrf-token": csrf }],
    [403, { origin, cookie: studentCookie, "x-csrf-token": csrf }],
    [400, { origin, cookie: adminCookie, "x-csrf-token": csrf, "Content-Type": "application/json" }, "{broken"],
  ];
  for (const [status, headers, body] of cases) {
    const response = await request("/api/admin/competitions", { method: "POST", headers, body });
    assert.equal(response.status, status, await response.text()); assertSecurity(response, true);
  }
});

test("actual regional API block returns JSON; page redirects belong only to Web", async () => {
  const headers = { "x-forwarded-for": "203.0.113.42", "x-geo-country": "CN", "x-geo-province": "BJ" };
  const api = await request("/api/me/session", { headers });
  assert.equal(api.status, 403); assertSecurity(api, true);
  assert.ok((await api.json()).reason);
  if (webDirectory) {
    const page = await request("/competitions", { headers });
    assert.equal(page.status, 307); assertSecurity(page, true);
    assert.equal(new URL(page.headers.get("location")!, origin).pathname, "/errors/forbidden");
  }
});

test("actual authenticated download preserves private no-store caching and MIME", async () => {
  const response = await request(`/api/uploads?key=${encodeURIComponent(avatarKey)}`, { headers: { cookie: studentCookie } });
  assert.equal(response.status, 200); assertSecurity(response);
  assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.ok(response.headers.get("content-disposition")?.includes("http.png"));
  assert.ok((await response.arrayBuffer()).byteLength > 0);
});

test("award review list and private downloads reject anonymous, foreign and revoked sessions", async () => {
  const foreign = await piiOperator([]);
  const reviewer = await piiOperator([{ role: "super_admin" }]);
  const download = `/api/uploads?key=${encodeURIComponent(avatarKey)}`;
  try {
    assert.equal((await apiRequest('/api/admin/award-certificates')).status, 401);
    assert.equal((await apiRequest('/api/admin/award-certificates', { headers: { cookie: foreign.cookie } })).status, 403);
    assert.equal((await apiRequest('/api/admin/award-certificates', { headers: { cookie: reviewer.cookie } })).status, 200);
    assert.equal((await apiRequest(download, { headers: { cookie: reviewer.cookie } })).status, 200);
    await pool.query('DELETE FROM role_assignment WHERE user_id=$1', [reviewer.id]);
    assert.equal((await apiRequest('/api/admin/award-certificates', { headers: { cookie: reviewer.cookie } })).status, 403);
    for (const method of ['GET', 'HEAD']) {
      for (const [cookie, expected] of [[undefined, 401], [foreign.cookie, 403], [reviewer.cookie, 403]] as const) {
        const response = await apiRequest(download, { method, headers: cookie ? { cookie } : {} });
        assert.equal(response.status, expected);
        assertSecurity(response, true);
      }
    }
    await pool.query("UPDATE \"user\" SET status='disabled' WHERE id=$1", [reviewer.id]);
    assert.equal((await apiRequest('/api/admin/award-certificates', { headers: { cookie: reviewer.cookie } })).status, 401);
    assert.equal((await apiRequest(download, { headers: { cookie: reviewer.cookie } })).status, 401);
  } finally {
    await pool.query('DELETE FROM "user" WHERE id=ANY($1::uuid[])', [[foreign.id, reviewer.id]]);
  }
});

test("actual guarded rate-limit response retains Retry-After and private headers", async () => {
  // Dedicated session: earlier portrait cases must not consume this quota.
  const rateUserId = randomUUID();
  await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,$2,$3)',
    [rateUserId, "HTTP限流测试用户", `${rateUserId}@example.invalid`]);
  const rateCookie = `${cookieName}=${await encode({ token: { uid: rateUserId }, secret, salt: cookieName })}; competition_csrf_token=${csrf}`;
  try {
    for (let attempt = 0; attempt < 13; attempt++) {
      const response = await request("/api/uploads", { method: "POST", body: new FormData(),
        headers: { origin, cookie: rateCookie, "x-csrf-token": csrf } });
      assertSecurity(response, true);
      assert.equal(response.status, attempt < 12 ? 400 : 429, await response.text());
      if (attempt === 12) assert.ok(Number(response.headers.get("retry-after")) > 0);
    }
    assert.equal(redisRequests, 0, "HTTP tests must never contact the inherited Redis endpoint");
  } finally {
    await pool.query('DELETE FROM "user" WHERE id=$1', [rateUserId]);
  }
});

test("submission and resubmission return actionable 400s for competition policy errors", async () => {
  const userId = randomUUID(), competitionId = randomUUID();
  const email = `${userId}@example.invalid`;
  await pool.query('INSERT INTO "user" (id,name,email,student_no,college,major,grade,phone) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [userId, "HTTP报名学生", email, "202600001", "金融学院", "金融学", "2026", "13800000000"]);
  await pool.query(`INSERT INTO competition (id,slug,title,category,status,summary,department,registration_mode,max_team_size,max_advisors,advisors_required)
    VALUES ($1,$2,'HTTP报名比赛','数学','registration_open','测试','学院','individual',1,1,true)`, [competitionId, competitionId]);
  const cookie = `${cookieName}=${await encode({ token: { uid: userId }, secret, salt: cookieName })}; competition_csrf_token=${csrf}`;
  const headers = { origin, cookie, "x-csrf-token": csrf, "Content-Type": "application/json" };
  const advisor = { name: "老师", college: "金融学院", major: "金融学", phone: "13800000001", email: "teacher@example.invalid" };
  const input = { competitionId, mode: "individual", applicantName: "HTTP报名学生", email, studentId: "202600001",
    college: "金融学院", major: "金融学", grade: "2026", phone: "13800000000", advisors: [advisor] };
  const failures = [
    { changes: { advisors: [advisor, advisor] }, message: "指导老师人数不能超过 1 人。" },
    { changes: { advisors: [] }, message: "本比赛要求必须填写至少一位指导老师信息。" },
  ];
  for (const { changes, message } of failures) {
    const response = await request("/api/applications", { method: "POST", headers, body: JSON.stringify({ ...input, ...changes }) });
    assert.equal(response.status, 400); assertSecurity(response, true);
    assert.equal((await response.json()).message, message);
  }
  await pool.query("UPDATE competition SET registration_mode='team' WHERE id=$1", [competitionId]);
  const mismatch = await request("/api/applications", { method: "POST", headers, body: JSON.stringify(input) });
  assert.equal(mismatch.status, 400); assert.equal((await mismatch.json()).message, "报名模式与比赛配置不一致。");
  await pool.query("UPDATE competition SET registration_mode='individual' WHERE id=$1", [competitionId]);
  const submitted = await request("/api/applications", { method: "POST", headers, body: JSON.stringify(input) });
  assert.equal(submitted.status, 201);
  const id = (await submitted.json()).application.id;
  await pool.query("UPDATE registration SET status='rejected' WHERE registration_no=$1", [id]);
  for (const { changes, message } of failures) {
    const response = await request(`/api/applications/${id}`, { method: "PUT", headers, body: JSON.stringify({ ...input, ...changes }) });
    assert.equal(response.status, 400); assertSecurity(response, true);
    assert.equal((await response.json()).message, message);
  }
  await pool.query("UPDATE competition SET registration_mode='team' WHERE id=$1", [competitionId]);
  const updated = await request(`/api/applications/${id}`, { method: "PUT", headers, body: JSON.stringify(input) });
  assert.equal(updated.status, 400); assert.equal((await updated.json()).message, "报名模式与比赛配置不一致。");
  assert.deepEqual((await pool.query("SELECT status,revision_no FROM registration WHERE registration_no=$1", [id])).rows[0], { status: "rejected", revision_no: 1 });
});

test("actual SSE retains no-transform, ready event and cancellation", async () => {
  const denied = await request("/api/admin/security/situation/live");
  assert.equal(denied.status, 401); assertSecurity(denied, true);
  const controller = new AbortController();
  const response = await request("/api/admin/security/situation/live", { headers: { cookie: adminCookie }, signal: controller.signal });
  const reader = response.body!.getReader();
  try {
    assert.equal(response.status, 200); assertSecurity(response);
    assert.equal(response.headers.get("cache-control"), "private, no-store, no-cache, no-transform, max-age=0");
    assert.equal(response.headers.get("x-accel-buffering"), "no");
    assert.ok(response.headers.get("content-type")?.startsWith("text/event-stream"));
    assert.ok(new TextDecoder().decode((await reader.read()).value).includes("event: ready"));
  }
  finally { controller.abort(); await reader.cancel().catch(() => undefined); }
});

test("alert commands persist their own status and audit the authorized actor", async () => {
  const id = randomUUID();
  await pool.query(`INSERT INTO security_alerts
    (id,alert_type,severity,rule_id,target_type,target_value,summary,first_seen_at,last_seen_at,fingerprint)
    VALUES ($1,'test','medium','test','test','test','test',now(),now(),$2)`, [id, id]);
  for (const [action, status] of Object.entries({ ack: "ack", ignore: "ignored", resolve: "resolved" })) {
    const route = `/api/admin/security/alerts/${id}/${action}`;
    const post = (cookie: string) => request(route, {
      method: "POST", headers: { origin, cookie, "x-csrf-token": csrf },
    });
    assert.equal((await post(studentCookie)).status, 403);
    const response = await post(adminCookie);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).alert.status, status);
    assert.equal((await pool.query("SELECT status FROM security_alerts WHERE id=$1", [id])).rows[0].status, status);
    const events = await pool.query(
      "SELECT user_id,event_type FROM security_events WHERE path=$1 AND metadata_json->>'alertId'=$2",
      [route, id],
    );
    assert.deepEqual(events.rows, [{ user_id: adminId, event_type: `security.alert.${action}` }]);
  }
});

test("actual content routes create, update and read the stored competition and notice bodies", async () => {
  const headers = { origin, cookie: adminCookie, "x-csrf-token": csrf, "content-type": "application/json" };
  const paddedLabel = " ".repeat(120) + "报名";
  const registrationStartAt = "2026-01-01T00:00:00.000Z";
  const created = await request("/api/admin/competitions", { method: "POST", headers, body: JSON.stringify({
    title: "HTTP内容比赛", category: "数学", competitionYear: 2026, recognition: "unlisted", summary: "摘要",
    department: "合成学院", registrationMode: "individual", maxTeamSize: 4, description: "<p>比赛正文</p>",
    ctaLabelOverride: paddedLabel, registrationStartAt, registrationEndAt: "2026-03-01", highlights: ["合成亮点"],
  }) });
  assert.equal(created.status, 201); assertSecurity(created, true);
  const { competition } = await created.json();
  assert.equal(competition.description, "<p>比赛正文</p>");
  assert.equal(competition.ctaLabelOverride, "报名");
  assert.equal(competition.maxTeamSize, 1);
  const patchCompetition = (changes: object, cookie = adminCookie) =>
    request(`/api/admin/competitions/${competition.id}`, {
      method: "PATCH", headers: { ...headers, cookie }, body: JSON.stringify(changes),
    });
  assert.equal((await patchCompetition({ ctaLabelOverride: paddedLabel }, studentCookie)).status, 403);
  const longLabel = await patchCompetition({ ctaLabelOverride: paddedLabel });
  assert.equal(longLabel.status, 400);
  assert.equal((await longLabel.json()).message, "比赛参数不合法。");
  const invalidWindow = await patchCompetition({ registrationEndAt: "2025-12-01" });
  assert.equal(invalidWindow.status, 400);
  assert.equal((await invalidWindow.json()).message, "报名开始时间必须早于报名截止时间");
  const clearEnd = await patchCompetition({ registrationEndAt: "" });
  assert.equal(clearEnd.status, 200);
  const saved = (await clearEnd.json()).competition;
  assert.equal(saved.registrationStartAt, registrationStartAt);
  assert.equal(saved.registrationEndAt, null);
  assert.deepEqual(saved.highlights, ["合成亮点"]);
  const noticeResponse = await request("/api/admin/notices", { method: "POST", headers, body: JSON.stringify({
    competitionId: competition.id, title: "HTTP内容通知", content: "<p>通知正文</p>", status: "draft",
  }) });
  assert.equal(noticeResponse.status, 201); assertSecurity(noticeResponse, true);
  const { notice } = await noticeResponse.json();
  assert.deepEqual(notice.lastOperator, { id: adminId, name: "HTTP管理员", kind: "user" });
  const editor = await piiOperator([{ role: "super_admin" }]);
  const updated = await request(`/api/admin/notices/${notice.id}`, { method: "PATCH", headers: { ...headers, cookie: editor.cookie },
    body: JSON.stringify({ competitionId: null, content: "<p>更新正文</p>" }) });
  assert.equal(updated.status, 200); assertSecurity(updated, true);
  const result = (await updated.json()).notice;
  assert.equal(result.competitionId, null); assert.equal(result.content, "<p>更新正文</p>");
  const fresh = await request("/api/admin/notices", { headers: { cookie: adminCookie } });
  const summary = (await fresh.json()).notices.find((item: { id: string }) => item.id === notice.id);
  assert.equal("content" in summary, false);
  assert.deepEqual(summary.lastOperator, { id: editor.id, name: "合成PII操作者", kind: "user" });
  assert.equal(summary.updatedAt, result.updatedAt);
  const detail = await request(`/api/admin/notices?id=${notice.id}`, { headers: { cookie: adminCookie } });
  assert.equal(detail.status, 200);
  assert.equal((await detail.json()).notice.content, "<p>更新正文</p>");
});

test("calendar HTTP rejects ambiguous months and never returns hidden competition data", async () => {
  const path = "/api/competitions/calendar";
  for (const query of ["", "?month=2027-13", "?month=2200-01", "?month=2027-01&month=2027-02", "?month=2027-01&status=draft"]) {
    assert.equal((await request(path + query)).status, 400);
  }
  const slug = randomUUID();
  const rows = await pool.query(`INSERT INTO competition(slug,title,category,summary,department,status,event_start_at)
    VALUES ($1,'跨月','合成','摘要','合成','upcoming','2098-12-31 16:00Z'),
           ($2,'隐藏','合成','隐藏','合成','draft','2098-12-31 16:00Z') RETURNING id`, [slug, slug + "-hidden"]);
  const response = await request(path + "?month=2099-01");
  assert.equal(response.status, 200);
  assertSecurity(response, true);
  assert.deepEqual(await response.json(), {
    events: [{ id: rows.rows[0].id, title: "跨月", kind: "eventStartAt", at: "2098-12-31T16:00:00.000Z" }],
  });
  assert.equal((await apiRequest("/api/profiles/site-team?userId=" + studentId)).status, 400);
});

test("public competition HTTP returns bounded summaries, excludes hidden totals and rejects invalid filters", async () => {
  const prefix = `http-summary-${randomUUID()}`;
  await pool.query(`INSERT INTO competition(slug,title,category,summary,department,status)
    VALUES ($1,$1,'合成','摘要','合成','upcoming'),($2,$2,'合成','隐藏','合成','draft')`, [prefix, prefix + "-hidden"]);
  const response = await apiRequest(`/api/competitions?keyword=${prefix}&limit=1`);
  assert.equal(response.status, 200);
  assertSecurity(response);
  const payload = await response.json();
  assert.equal(payload.total, 1);
  assert.equal(payload.competitions.length, 1);
  assert.equal(payload.limit, 1);
  assert.equal(payload.offset, 0);
  assert.equal(payload.competitions[0].title, prefix);
  for (const field of ["description", "faqs", "attachments", "createdBy", "descriptionStorageKey"]) {
    assert.equal(field in payload.competitions[0], false);
  }
  const hidden = await apiRequest(`/api/competitions?keyword=${prefix}&status=draft`);
  assert.equal((await hidden.json()).total, 0);
  for (const query of ["limit=101", "offset=-1", "status=unknown", "year=NaN"]) {
    const invalid = await apiRequest(`/api/competitions?${query}`);
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, "INVALID_REQUEST");
  }
});

test("public homepage HTML isolates identity while current session and personal pages retain authenticated access", {skip: !webDirectory}, async () => {
  const anonymous = await request("/");
  const signedIn = await request("/", { headers: { cookie: adminCookie } });
  assert.equal(anonymous.status, 200);
  assert.equal(signedIn.status, 200);
  const anonymousHtml = await anonymous.text();
  const signedInHtml = await signedIn.text();
  assert.ok(anonymousHtml.includes('/sign-in'));
  // Current Web loads the navbar/hero identity from /api/me/session after hydration.
  assert.ok(signedInHtml.includes('/sign-in'));
  assert.equal(signedInHtml.includes("HTTP管理员"), false);
  assert.equal(anonymousHtml.includes("HTTP管理员"), false);
  assert.ok(anonymousHtml.includes('/competitions'));
  assert.ok(signedInHtml.includes('/competitions'));
  assert.equal((await request('/api/me/session')).status, 401);
  const session = await request('/api/me/session', { headers: { cookie: adminCookie } });
  assert.equal(session.status, 200);
  assertSecurity(session, true);
  const { user } = await session.json();
  assert.equal(user.id, adminId);
  assert.equal(user.name, 'HTTP管理员');
  const personal = await request('/me/applications', { headers: { cookie: adminCookie } });
  assert.equal(personal.status, 200);
  const personalHtml = await personal.text();
  assert.ok(personalHtml.includes('我的报名') && personalHtml.includes('HTTP管理员'));
});


test("published assets, legacy URLs and derivatives fail closed after withdrawal or reference loss", async () => {
  const id=randomUUID(); const bucket=`asset-${id}`;
  const keys=['original','thumb','large'].map(name => `uploads/public/award/${bucket}/${name}.png`);
  const directory=path.join(storageRoot!,'public','award',bucket);
  await mkdir(directory,{recursive:true});
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=','base64');
  for (const name of ['original','thumb','large','orphan']) await writeFile(path.join(directory,`${name}.png`),bytes);
  await pool.query("INSERT INTO award_certificate(id,user_id,competition_id,competition_title,image_url,image_thumb_url,image_large_url) VALUES ($1,$2,$3,'HTTP合成比赛',$4,$5,$6)",[id,studentId,bucket,...keys]);
  const old=(key:string) => `/api/uploads?key=${encodeURIComponent(key)}`;
  assert.equal((await request(old(keys[0]))).status,401);
  assert.equal((await request(old(keys[0]),{headers:{cookie:studentCookie}})).status,200);
  assert.equal((await request(old(keys[0]),{headers:{cookie:adminCookie}})).status,200);
  assert.equal((await request('/api/uploads?key=uploads/private/rich_text/notice-test/body.html',{headers:{cookie:studentCookie}})).status,403);
  await pool.query("UPDATE award_certificate SET status='approved' WHERE id=$1",[id]);
  const urls=[];
  for (const key of keys) {
    const version=await getPublicAssetVersion(key); assert.ok(version);
    const url=`/api/portal/assets?key=${encodeURIComponent(key)}&version=${version}`; urls.push(url);
    const response=await request(url); assert.equal(response.status,200); assert.equal(response.headers.get('set-cookie'),null);
    assert.equal(response.headers.get('content-type'),'image/png'); assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
    assert.equal((await request(old(key))).status,200);

  }
  assert.equal((await request(old(`uploads/public/award/${bucket}/orphan.png`))).status,401);
  await pool.query('ALTER TABLE award_certificate RENAME TO unavailable_asset_fixture');
  try { assert.equal((await request(urls[0])).status,503); }
  finally { await pool.query('ALTER TABLE unavailable_asset_fixture RENAME TO award_certificate'); }
  await pool.query("UPDATE award_certificate SET status='rejected' WHERE id=$1",[id]);
  for (const url of urls) { const response=await request(url); assert.equal(response.status,404); assertSecurity(response,true); }
  assert.equal((await request(old(keys[0]))).status,401);
  await pool.query("UPDATE award_certificate SET status='approved',image_url='uploads/public/award/another-resource/cross.png' WHERE id=$1",[id]);
  assert.equal((await request(urls[0])).status,404);
  await pool.query('DELETE FROM award_certificate WHERE id=$1',[id]);
  for (const url of urls) assert.equal((await request(url)).status,404);
});


test("round six HTTP: streamed JSON limits reject club and user writes without side effects while retired commands stay 410", async () => {
  const slug = clubsData[clubsData.length - 1]!.id;
  const contentId = randomUUID(), createdId = randomUUID(), targetUserId = randomUUID();
  const headers = { origin, cookie: adminCookie, "x-csrf-token": csrf, "content-type": "application/json" };
  const contentsPath = `/api/admin/clubs/${slug}/contents`;
  // A stream has no computed Content-Length; every reader must count actual chunks.
  const oversizedBody = (payload: unknown) => {
    const bytes = new TextEncoder().encode(" ".repeat(1024 * 1024) + JSON.stringify(payload));
    let offset = 0;
    return new ReadableStream<Uint8Array>({ pull(controller) {
      if (offset === bytes.length) { controller.close(); return; }
      const next = Math.min(offset + 65536, bytes.length);
      controller.enqueue(bytes.subarray(offset, next)); offset = next;
    } });
  };
  try {
    await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,\'请求上界合成用户\',$2)', [targetUserId, `${targetUserId}@example.invalid`]);
    await pool.query(`INSERT INTO club_content(id,club_slug,author_id,content_type,title,content,status)
      VALUES($1,$2,$3,'announcement','请求上界原始标题','原始正文','draft')`, [contentId, slug, targetUserId]);
    const contentBefore = (await pool.query("SELECT * FROM club_content WHERE id=$1", [contentId])).rows;
    const contactsBefore = (await pool.query("SELECT * FROM club_contact WHERE club_slug=$1 ORDER BY id", [slug])).rows;
    const userBefore = (await pool.query('SELECT * FROM "user" WHERE id=$1', [targetUserId])).rows;
    const writes = [
      [contentsPath, "POST", { commandId: createdId, contentType: "announcement", title: "不能创建", content: "<p>不能创建</p>" }],
      [`${contentsPath}/${contentId}`, "PATCH", { expectedRevision: 1, title: "不能修改" }],
      [`${contentsPath}/${contentId}/publish`, "POST", { expectedRevision: 1 }],
      [`/api/admin/clubs/${slug}/contacts`, "PUT", [{ contactType: "email", value: "cannot-write@example.invalid" }]],
      [`/api/admin/users/${targetUserId}`, "PATCH", { status: "disabled" }],
    ] as const;
    for (const [route, method, payload] of writes) {
      const response = await apiRequest(route, { method, headers, body: oversizedBody(payload), duplex: "half" } as RequestInit);
      assert.equal(response.status, 413, route); assertSecurity(response, true);
      assert.equal((await response.json()).code, "BODY_LIMIT", route);
    }
    for (const route of [
      `/api/me/clubs/${slug}/contents/${contentId}/submit`,
      `/api/me/clubs/${slug}/contents/${contentId}/withdraw`,
      `/api/admin/clubs/contents/${contentId}/review`,
    ]) {
      const response = await apiRequest(route, { method: "POST", headers, body: oversizedBody({ expectedRevision: 1 }), duplex: "half" } as RequestInit);
      assert.equal(response.status, 410, route); assertSecurity(response, true);
      assert.equal((await response.json()).code, "WORKFLOW_RETIRED", route);
    }
    assert.deepEqual((await pool.query("SELECT * FROM club_content WHERE id=$1", [contentId])).rows, contentBefore);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM club_content WHERE id=$1", [createdId])).rows[0].n, 0);
    assert.deepEqual((await pool.query("SELECT * FROM club_contact WHERE club_slug=$1 ORDER BY id", [slug])).rows, contactsBefore);
    assert.deepEqual((await pool.query('SELECT * FROM "user" WHERE id=$1', [targetUserId])).rows, userBefore);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM role_assignment WHERE user_id=$1", [targetUserId])).rows[0].n, 0);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM club_content_logs WHERE content_id=$1", [contentId])).rows[0].n, 0);
  } finally {
    await pool.query("DELETE FROM club_content WHERE id=ANY($1::uuid[])", [[contentId, createdId]]);
    await pool.query('DELETE FROM "user" WHERE id=$1', [targetUserId]);
  }
});

test("round six HTTP: oversized club collections return explicit 413 across workbench governance administrators and public contacts", async () => {
  const slug = clubsData[clubsData.length - 1]!.id;
  const prefix = randomUUID();
  const userIds: string[] = [], contentIds: string[] = [], contactIds: string[] = [];
  try {
    const members = await pool.query(`INSERT INTO "user"(name,email)
      SELECT '集合上界合成管理员-'||n,$1||n||'@example.invalid' FROM generate_series(1,1001) n RETURNING id`, [prefix]);
    userIds.push(...members.rows.map(row => row.id));
    await pool.query(`INSERT INTO role_assignment(user_id,role,scope_type,club_slug)
      SELECT id,'club_admin','club',$2 FROM unnest($1::uuid[]) AS members(id)`, [userIds, slug]);
    const contents = await pool.query(`INSERT INTO club_content(club_slug,author_id,content_type,title,content,status)
      SELECT $1,$2,'announcement','集合上界内容-'||n,'合成正文','published' FROM generate_series(1,1001) n RETURNING id`, [slug, userIds[0]]);
    contentIds.push(...contents.rows.map(row => row.id));
    const contacts = await pool.query(`INSERT INTO club_contact(club_slug,contact_type,label,value,display_order)
      SELECT $1,'email','集合上界联系人-'||n,$2||n||'@example.invalid',n FROM generate_series(1,51) n RETURNING id`, [slug, prefix]);
    contactIds.push(...contacts.rows.map(row => row.id));
    for (const route of [
      `/api/admin/clubs/${slug}/contents?type=announcement&status=published`,
      `/api/me/clubs/${slug}/contents?type=announcement&status=published`,
      `/api/admin/clubs/contents?clubSlug=${encodeURIComponent(slug)}&status=published`,
      `/api/admin/clubs/${slug}/admins`,
      `/api/admin/clubs/${slug}/contacts`,
      `/api/clubs/${slug}`,
    ]) {
      const response = await apiRequest(route, { headers: route.startsWith("/api/clubs/") ? {} : { cookie: adminCookie } });
      assert.equal(response.status, 413, route); assertSecurity(response, true);
      assert.equal((await response.json()).code, "COLLECTION_LIMIT_EXCEEDED", route);
    }
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM club_content WHERE id=ANY($1::uuid[])", [contentIds])).rows[0].n, 1001);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM club_contact WHERE id=ANY($1::uuid[])", [contactIds])).rows[0].n, 51);
  } finally {
    // Only remove this test's rows; the fixed slug may have existing shared fixtures.
    await pool.query("DELETE FROM club_contact WHERE id=ANY($1::uuid[])", [contactIds]);
    await pool.query("DELETE FROM club_content WHERE id=ANY($1::uuid[])", [contentIds]);
    await pool.query('DELETE FROM "user" WHERE id=ANY($1::uuid[])', [userIds]);
  }
});

test("actual club and experience adapters retain ownership, conflict status and shared security headers", async () => {
  const adminHeaders = { origin, cookie: adminCookie, "x-csrf-token": csrf, "content-type": "application/json" };
  const studentHeaders = { ...adminHeaders, cookie: studentCookie };
  const clubPath = '/api/me/clubs/' + clubsData[0].id + '/contents';
  const denied = await request(clubPath, { method: "POST", headers: studentHeaders,
    body: JSON.stringify({ contentType: "announcement", title: "无权限", content: "<p>正文</p>" }) });
  assert.equal(denied.status, 403); assertSecurity(denied, true);
  const missingCover = await request(clubPath, { method: "POST", headers: adminHeaders, body: JSON.stringify({ contentType: "announcement", title: "缺封面" }) });
  assert.equal(missingCover.status, 422); assert.equal((await missingCover.json()).field, "coverImage");
  const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: "blue" } }).png().toBuffer();
  const uploadForm = new FormData(); uploadForm.set("scope", "club"); uploadForm.set("clubSlug", clubsData[0].id); uploadForm.set("files", new File([new Uint8Array(image)], "http-cover.png", { type: "image/png" }));
  const upload = await request("/api/uploads", { method: "POST", headers: { origin, cookie: adminCookie, "x-csrf-token": csrf }, body: uploadForm });
  assert.equal(upload.status, 201); const coverImage = (await upload.json()).files[0].publicUrl;
  const clubCreation = { commandId: randomUUID(), contentType: "announcement", title: "HTTP社团", content: `<p>社团正文<img src="${coverImage}"></p>`, coverImage };
  const createClub = await request(clubPath, { method: "POST", headers: adminHeaders, body: JSON.stringify(clubCreation) });
  assert.equal(createClub.status, 201); assertSecurity(createClub, true);
  const club = (await createClub.json()).data;
  const replayCreation = await request(clubPath, { method: "POST", headers: adminHeaders, body: JSON.stringify(clubCreation) });
  assert.equal(replayCreation.status, 201);
  assert.equal((await replayCreation.json()).data.revision, 1);
  const updateClub = await request(clubPath + '/' + club.id, { method: "PATCH", headers: adminHeaders,
    body: JSON.stringify({ expectedRevision: 1, content: "<p>社团修改</p>" }) });
  assert.equal(updateClub.status, 200); assertSecurity(updateClub, true);
  const changedCreation = await request(clubPath, { method: "POST", headers: adminHeaders, body: JSON.stringify(clubCreation) });
  assert.equal(changedCreation.status, 409); assertSecurity(changedCreation, true);
  assert.equal((await changedCreation.json()).code, "VERSION_CONFLICT");
  const freshClub = await request(clubPath + '/' + club.id, { headers: adminHeaders });
  const freshClubData = await freshClub.json();
  assert.equal(freshClubData.data.content, "<p>社团修改</p>");
  assert.equal(freshClubData.canEdit, true);
  assert.equal((await request(clubPath + "/" + club.id, { headers: studentHeaders })).status, 403);
  const adminPath = '/api/admin/clubs/' + clubsData[0].id + '/contents/' + club.id;
  assert.equal((await request(adminPath + '/publish', { method: "POST", headers: studentHeaders, body: JSON.stringify({ expectedRevision: 2 }) })).status, 403);
  for (const action of ['submit', 'withdraw']) {
    const retired = await request(clubPath + '/' + club.id + '/' + action, { method: "POST", headers: adminHeaders });
    assert.equal(retired.status, 410); assert.equal((await retired.json()).code, "WORKFLOW_RETIRED");
  }
  const retiredReview = await request('/api/admin/clubs/contents/' + club.id + '/review', { method: "POST", headers: adminHeaders, body: JSON.stringify({ action: "approve" }) });
  assert.equal(retiredReview.status, 410);
  const publish = () => request(adminPath + '/publish', { method: "POST", headers: adminHeaders, body: JSON.stringify({ expectedRevision: 2 }) });
  assert.equal((await publish()).status, 200); assert.equal((await publish()).status, 200);
  const publicPath = '/api/clubs/' + clubsData[0].id + '/contents/' + club.id;
  const publicRead = await apiRequest(publicPath); assert.equal(publicRead.status, 200);
  assert.equal((await publicRead.json()).data.content, "<p>社团修改</p>");
  const publishedEdit = await request(adminPath, { method: "PATCH", headers: adminHeaders, body: JSON.stringify({ expectedRevision: 3, content: "<p>公开新版本</p>" }) });
  assert.equal(publishedEdit.status, 200); assert.equal((await publishedEdit.json()).data.status, "published");
  assert.equal((await (await apiRequest(publicPath)).json()).data.content, "<p>公开新版本</p>");
  const stale = await request(adminPath, { method: "PATCH", headers: adminHeaders, body: JSON.stringify({ expectedRevision: 3, title: "不能覆盖" }) });
  assert.equal(stale.status, 409); assert.equal((await stale.json()).code, "VERSION_CONFLICT");
  assert.equal((await request(adminPath + '/offline', { method: "POST", headers: adminHeaders, body: JSON.stringify({ expectedRevision: 4 }) })).status, 200);
  assert.equal((await apiRequest(publicPath)).status, 404);
  await pool.query("UPDATE club_content SET status='pending_review' WHERE id=$1", [club.id]);
  const clubConflict = await request(clubPath + '/' + club.id, { method: "PATCH", headers: adminHeaders, body: JSON.stringify({ title: "不能覆盖" }) });
  assert.equal(clubConflict.status, 409); assertSecurity(clubConflict, true);
  assert.equal((await (await request(clubPath + "/" + club.id, { headers: adminHeaders })).json()).canEdit, false);

  const competitionId = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department) VALUES ($1,$2,'HTTP经验比赛','数学','摘要','学院')", [competitionId, competitionId]);
  const invite = await request('/api/admin/experience-posts/invite', { method: "POST", headers: adminHeaders,
    body: JSON.stringify({ userId: studentId, competitionId, title: "HTTP经验" }) });
  assert.equal(invite.status, 201); assertSecurity(invite, true);
  const post = (await invite.json()).data;
  const postPath = '/api/me/experience-posts/' + post.id;
  const wrongOwner = await request(postPath, { method: "PUT", headers: adminHeaders, body: JSON.stringify({ content: "<p>越权</p>" }) });
  assert.equal(wrongOwner.status, 404); assertSecurity(wrongOwner, true);
  const updatePost = await request(postPath, { method: "PUT", headers: studentHeaders, body: JSON.stringify({ content: "<p>经验正文</p>" }) });
  assert.equal(updatePost.status, 200); assertSecurity(updatePost, true);
  const freshPost = await request(postPath, { headers: studentHeaders });
  assert.equal((await freshPost.json()).data.content, "<p>经验正文</p>");
  await pool.query("UPDATE experience_post SET status='pending_review' WHERE id=$1", [post.id]);
  const postConflict = await request(postPath, { method: "PUT", headers: studentHeaders, body: JSON.stringify({ content: "<p>不能覆盖</p>" }) });
  assert.equal(postConflict.status, 409); assertSecurity(postConflict, true);
  for (const command of ["submit", "withdraw", "offline", "delete"]) {
    const remove = command === "delete";
    const denied = await request(remove ? postPath : postPath + "/" + command, {
      method: remove ? "DELETE" : "POST", headers: adminHeaders,
    });
    assert.equal(denied.status, 404, command);
    assert.equal((await denied.json()).message, "文章不存在。");
  }
  async function authorCommand(suffix: string, status: number) {
    const response = await request(postPath + suffix, { method: suffix ? "POST" : "DELETE", headers: studentHeaders });
    assert.equal(response.status, status, suffix);
    assertSecurity(response, true);
    const body = await response.json();
    if (status === 200) assert.deepEqual(body, { success: true });
    return body;
  }
  assert.equal((await authorCommand("/submit", 400)).message, "仅草稿状态可提交审核。");
  assert.equal((await authorCommand("/offline", 400)).message, "仅已发布的文章可下线。");
  await authorCommand("/withdraw", 200);
  await authorCommand("/withdraw", 200);
  await authorCommand("/submit", 200);
  assert.equal((await (await request(postPath, { headers: studentHeaders })).json()).data.status, "pending_review");
  await pool.query("UPDATE experience_post SET status='published' WHERE id=$1", [post.id]);
  await authorCommand("/offline", 200);
  assert.equal((await (await request(postPath, { headers: studentHeaders })).json()).data.status, "offline");
  await authorCommand("", 200);
  assert.equal((await request(postPath, { headers: studentHeaders })).status, 404);
});

test("security reads, writes and actions retain authorization, TTL, receipt and rollback", async () => {
  const adminHeaders = { origin, cookie: adminCookie, "x-csrf-token": csrf, "content-type": "application/json" };
  const reviewer = await piiOperator([{ role: "security_admin" }]);
  const reviewerHeaders = { ...adminHeaders, cookie: reviewer.cookie };
  for (const [route, method] of [["actions", "POST"], ["ip-whitelist", "POST"], ["access-policy", "PATCH"]] as const) {
    const response = await apiRequest("/api/admin/security/" + route, { method, headers: adminHeaders, body: " ".repeat(1024 * 1024 + 1) });
    assert.equal(response.status, 413, route); assertSecurity(response, true);
  }
  const indefinite = await request("/api/admin/security/actions", { method: "POST", headers: adminHeaders, body: JSON.stringify({ actionType: "allow_ip", targetType: "ip", targetValue: "192.0.2.168/32", reason: "合成无期限放行", ttlSeconds: 0 }) });
  assert.equal(indefinite.status, 400);
  const proposed = await request("/api/admin/security/ip-whitelist", { method: "POST", headers: adminHeaders, body: JSON.stringify({ ipCidr: "192.0.2.166/32", remark: "合成兼容入口申请" }) });
  assert.equal(proposed.status, 201);
  const proposal = await proposed.json();
  assert.equal(proposal.pendingApproval, true); assert.equal(proposal.action.status, "pending"); assert.equal(proposal.item, undefined);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM ip_whitelist WHERE ip_cidr='192.0.2.166/32'")).rows[0].n, 0);
  const studentHeaders = { ...adminHeaders, cookie: studentCookie };
  for (const route of ["situation/overview", "situation/map", "situation/events", "access-policy", "ip-whitelist", "actions", "events", "alerts"]) {
    const denied = await request("/api/admin/security/" + route, { headers: studentHeaders });
    assert.equal(denied.status, 403, route); assertSecurity(denied, true);
    const allowed = await request("/api/admin/security/" + route, { headers: adminHeaders });
    assert.equal(allowed.status, 200, route); assertSecurity(allowed, true);
  }
  for (const [route, method, body] of [["access-policy","PATCH",{enabled:false}], ["ip-whitelist","POST",{ipCidr:"192.0.2.10/32"}], ["actions","POST",{actionType:"allow_ip",targetType:"ip",targetValue:"192.0.2.10/32",reason:"合成验证",ttlSeconds:60}]] as const) {
    const response = await request("/api/admin/security/" + route, { method, headers: studentHeaders, body: JSON.stringify(body) });
    assert.equal(response.status, 403); assertSecurity(response, true);
  }
  const created = await request("/api/admin/security/actions", { method: "POST", headers: adminHeaders,
    body: JSON.stringify({actionType:"allow_ip",targetType:"ip",targetValue:"192.0.2.10/32",reason:"合成验证",ttlSeconds:60}) });
  assert.equal(created.status, 201); assertSecurity(created, true);
  const { action } = await created.json();
  assert.equal(action.status, "pending"); assert.equal(action.ttlSeconds, 60);
  assert.ok(Math.abs(new Date(action.expiresAt).getTime() - new Date(action.createdAt).getTime() - 60000) < 1000);
  const actionPath = "/api/admin/security/actions/" + action.id;
  for (const operation of ["execute", "rollback"]) {
    const denied = await request(actionPath + "/" + operation, { method: "POST", headers: studentHeaders, body: "{}" });
    assert.equal(denied.status, 403); assertSecurity(denied, true);
  }
  const selfApproved = await request(actionPath + "/execute", { method: "POST", headers: adminHeaders, body: "{}" });
  assert.equal(selfApproved.status, 403); assertSecurity(selfApproved, true);
  const executed = await request(actionPath + "/execute", { method: "POST", headers: reviewerHeaders, body: JSON.stringify({detail:"合成执行"}) });
  assert.equal(executed.status, 200, await executed.clone().text()); assertSecurity(executed, true);
  const execution = await executed.json();
  assert.equal(execution.action.status, "success"); assert.equal(execution.receipt.status, "success");
  const whitelistId = execution.action.metadata.whitelist_entry_id;
  const whitelist = await request("/api/admin/security/ip-whitelist", { headers: adminHeaders });
  const entry = (await whitelist.json()).items.find((item: {id:number}) => item.id === whitelistId);
  assert.equal(entry.ipCidr, action.targetValue); assert.equal(entry.enabled, true);
  assert.ok(new Date(entry.expiresAt).getTime() > Date.now());
  const second = await request(actionPath + "/execute", { method: "POST", headers: adminHeaders, body:"{}" });
  assert.equal(second.status, 409);
  const rollback = await request(actionPath + "/rollback", { method: "POST", headers: adminHeaders, body: JSON.stringify({detail:"合成回滚"}) });
  assert.equal(rollback.status, 200); assertSecurity(rollback, true);
  const rolled = await rollback.json(); assert.equal(rolled.action.status, "rolled_back"); assert.equal(rolled.receipt.status,"rolled_back");
  const remaining = await request("/api/admin/security/ip-whitelist", { headers: adminHeaders });
  assert.ok(!(await remaining.json()).items.some((item: {id:number}) => item.id === whitelistId));
  const receipts = await pool.query("SELECT status FROM security_action_receipts WHERE action_id=$1",[action.id]);
  assert.deepEqual(receipts.rows.map(item => item.status).sort(), ["rolled_back","success"]);
  const page = await request("/api/admin/security/actions?status=rolled_back&target_value=192.0.2.10%2F32&page_size=1",{headers:adminHeaders});
  const listing = await page.json(); assert.equal(listing.total,1); assert.equal(listing.items[0].id,action.id);
  const unsupported = await request("/api/admin/security/actions",{method:"POST",headers:adminHeaders,body:JSON.stringify({actionType:"block_ip",targetType:"ip",targetValue:"192.0.2.20/32",reason:"未接执行器"})});
  assert.equal(unsupported.status,201); const unsupportedId=(await unsupported.json()).action.id;
  const noExecutor = await request("/api/admin/security/actions/"+unsupportedId+"/execute",{method:"POST",headers:adminHeaders,body:"{}"});
  assert.equal(noExecutor.status,501); assertSecurity(noExecutor,true);
});


test("infrastructure health exposes only status and private no-store responses", async () => {
  for (const [suffix, status] of [["", "ok"], ["?ready=1", "ready"]]) {
    const response = await apiRequest("/api/health" + suffix);
    assert.equal(response.status, 200); assertSecurity(response, true);
    assert.deepEqual(await response.json(), { status });
  }
  assert.equal((await fetch(apiOrigin + "/")).status, 404);
});

test("standalone HTTP session rechecks revoked grants and disabled identity", async () => {
  const userId = randomUUID();
  await pool.query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3)', [userId, "撤权测试", `${userId}@example.invalid`]);
  await pool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES ($1,'super_admin','global')", [userId]);
  const cookie = `${cookieName}=${await encode({ token: { uid: userId }, secret, salt: cookieName })}`;
  const before = await request("/api/me/session", { headers: { cookie } });
  assert.equal(before.status, 200); assert.equal((await before.json()).user.role, "super_admin");
  await pool.query("DELETE FROM role_assignment WHERE user_id=$1", [userId]);
  const revoked = await request("/api/me/session", { headers: { cookie } });
  assert.equal(revoked.status, 200); assert.equal((await revoked.json()).user.role, "student_user");
  await pool.query('UPDATE "user" SET status=$2 WHERE id=$1', [userId, "disabled"]);
  const disabled = await request("/api/me/session", { headers: { cookie } });
  assert.equal(disabled.status, 401); assertSecurity(disabled, true);
});

test("actual question HTTP and legacy ask share identity, scope, state and fresh visibility", async () => {
  const competitionId = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,status,summary,department,registration_mode,max_team_size) VALUES($1::uuid,$1::text,'HTTP问答','数学','registration_open','合成摘要','合成学院','individual',1)", [competitionId]);
  const headers = { origin, cookie: studentCookie, "x-csrf-token": csrf, "content-type": "application/json" };
  const command = (payload: object, cookie = studentCookie) => request("/api/questions/commands", { method: "POST", headers: { ...headers, cookie }, body: JSON.stringify({ competitionId, ...payload }) });
  const asked = await apiRequest("/api/questions", { method: "POST", headers, body: JSON.stringify({ competitionId, title: "HTTP契约问题", body: "用于验证独立API内容与权限的合成正文。", authorId: "forged" }) });
  assert.equal(asked.status, 201); assertSecurity(asked, true);
  const questionId = (await asked.json()).question.id;
  assert.equal((await pool.query('SELECT author_id FROM question WHERE id=$1', [questionId])).rows[0].author_id, studentId);
  const detailUrl = `/api/questions/${questionId}?competitionId=${competitionId}`;
  const listUrl = `/api/questions?competitionId=${competitionId}&pageSize=1`;
  const list = await apiRequest(listUrl); assert.equal(list.status, 200); assertSecurity(list, true);
  assert.equal((await list.json()).questions.length, 1);
  assert.equal((await apiRequest(`/api/questions?competitionId=${competitionId}&pageSize=51`)).status, 400);
  const foreign = await command({ operation: "answer", competitionId: randomUUID(), questionId, body: "越界" }); assert.equal(foreign.status, 400);
  const answered = await command({ operation: "answer", questionId, body: "HTTP回答", actor: { userId: "forged", role: "super_admin" } });
  assert.equal(answered.status, 201); const answerId = (await answered.json()).result.id;
  const comment = await command({ operation: "comment", questionId, answerId, body: "HTTP评论" }); assert.equal(comment.status, 201);
  const commentId = (await comment.json()).result.id;
  const crossComment = await command({ operation: "comment", questionId, parentId: commentId, body: "错误父节点" }); assert.equal(crossComment.status, 400);
  const accepted = await command({ operation: "accept", questionId, answerId }); assert.equal(accepted.status, 200);
  const deniedDelete = await command({ operation: "deleteAnswer", questionId, answerId, roles: ["super_admin"] }); assert.equal(deniedDelete.status, 403);
  const closed = await command({ operation: "moderate", questionId, action: "close" }, adminCookie); assert.equal(closed.status, 200);
  assert.equal((await command({ operation: "answer", questionId, body: "关闭后回答" })).status, 400);
  const fresh = await apiRequest(detailUrl); assert.equal(fresh.status, 200); assertSecurity(fresh, true);
  const value = await fresh.json(); assert.equal(value.question.status, "closed"); assert.equal(value.answers.length, 1); assert.equal(value.comments.length, 1);
  const hidden = await command({ operation: "moderate", questionId, action: "hide" }, adminCookie); assert.equal(hidden.status, 200);
  const withdrawn = await apiRequest(detailUrl); assert.equal(withdrawn.status, 404); assertSecurity(withdrawn, true);
  assert.equal((await (await apiRequest(listUrl)).json()).questions.length, 0);
  assert.equal((await apiRequest(detailUrl, { headers: { cookie: adminCookie } })).status, 200);
  const deleted = await command({ operation: "deleteQuestion", questionId }, adminCookie); assert.equal(deleted.status, 200);
  assert.equal((await apiRequest(detailUrl, { headers: { cookie: adminCookie } })).status, 404);
});

test("actual legacy ask and command ask cannot double their rate quota", async () => {
  const userId = randomUUID(); const competitionId = randomUUID();
  await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,$2,$3)', [userId, "限流合成用户", `${userId}@example.invalid`]);
  await pool.query("INSERT INTO competition(id,slug,title,category,status,summary,department,registration_mode,max_team_size) VALUES($1::uuid,$1::text,'限流问答','数学','registration_open','摘要','学院','individual',1)", [competitionId]);
  const cookie = `${cookieName}=${await encode({ token: { uid: userId }, secret, salt: cookieName })}; competition_csrf_token=${csrf}`;
  for (let i = 0; i < 11; i++) {
    const response = await apiRequest(i % 2 ? "/api/questions/commands" : "/api/questions", { method: "POST",
      headers: { origin, cookie, "x-csrf-token": csrf, "content-type": "application/json" },
      body: JSON.stringify({ operation: "ask", competitionId, title: `限流问题${i}`, body: "用于验证两个入口共享额度的合成正文。" }) });
    assert.equal(response.status, i < 10 ? 201 : 429); assertSecurity(response, true);
    if (i === 10) assert.ok(Number(response.headers.get("retry-after")) > 0);
  }
});

test("split Web SSR and application reads retain owner/member boundaries and current state", {skip: !webDirectory}, async () => {
  const competitionId = randomUUID(); const otherId = randomUUID();
  await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,$2,$3)', [otherId, "另一合成用户", `${otherId}@example.invalid`]);
  await pool.query("INSERT INTO competition(id,slug,title,category,status,summary,department,registration_mode,max_team_size,max_advisors,sub_tracks_json) VALUES($1::uuid,$1::text,'迁移报名比赛','数学','registration_open','摘要','学院','individual',1,1,'[]')", [competitionId]);
  const otherCookie = `${cookieName}=${await encode({token:{uid:otherId},secret,salt:cookieName})}; competition_csrf_token=${csrf}`;
  const input = {competitionId, mode: "individual", applicantName: "HTTP学生", email: `${studentId}@example.invalid`, studentId:"202600001", college:"合成学院", major:"数学", grade:"2026", phone:"13800000000", advisors:[]};
  const headers = {origin, cookie:studentCookie, "x-csrf-token":csrf, "content-type":"application/json"};
  const created = await request("/api/applications", {method:"POST",headers,body:JSON.stringify(input)});
  assert.equal(created.status,201,await created.clone().text()); const applicationId=(await created.json()).application.id;
  const detail=await request(`/api/me/applications/${applicationId}`,{headers:{cookie:studentCookie}});
  assert.equal(detail.status,200); const payload=await detail.json(); assert.equal(payload.application.accessRole,"owner"); assert.ok(payload.editData); assert.ok(payload.logs.length);
  assert.equal((await request(`/api/me/applications/${applicationId}`,{headers:{cookie:otherCookie}})).status,404);
  const page=await request(`/me/applications/${applicationId}`,{headers:{cookie:studentCookie}});
  assert.equal(page.status,200); assert.ok((await page.text()).includes("迁移报名比赛"));
  const withdraw=await request(`/api/applications/${applicationId}/withdraw`,{method:"POST",headers,body:JSON.stringify({reason:"合成撤回"})});
  assert.equal(withdraw.status,200,await withdraw.clone().text());
  const current=await request(`/api/me/applications/${applicationId}`,{headers:{cookie:studentCookie}}); assert.equal((await current.json()).application.status,"withdrawn");
  const revised=await request(`/api/applications/${applicationId}`,{method:"PUT",headers,body:JSON.stringify({...input,statement:"修改后重新提交"})});
  assert.equal(revised.status,200,await revised.clone().text());
  const refreshed=await request(`/me/applications/${applicationId}`,{headers:{cookie:studentCookie}}); assert.equal(refreshed.status,200); assert.ok((await refreshed.text()).includes("修改后重新提交"));
  const publicDetail=await apiRequest(`/api/portal/competitions/${competitionId}`); assert.equal(publicDetail.status,200); assert.ok(!("subTracks" in (await publicDetail.json()).competition));
  assert.equal((await apiRequest(`/api/competitions/${competitionId}`)).status,401);
  const registration=await request(`/competitions/${competitionId}/apply`,{headers:{cookie:studentCookie}}); assert.equal(registration.status,200); assert.ok((await registration.text()).includes("校内报名"));
});

test("public preview drops real identity, blocks forms and writes, and canonical authority rejects spoofing", {skip: !webDirectory}, async () => {
  for (const route of ["/sign-in", "/sign-up", "/reset-password", "/me/profile", "/admin", "/competitions/synthetic/apply"]) {
    const response=await fetch(previewOrigin+route,{headers:{cookie:studentCookie},redirect:"manual"}); assert.equal(response.status,503); assert.equal(response.headers.get("set-cookie"),null); assert.ok(!(await response.text()).includes('type="password"'));
  }
  const identity=await fetch(previewOrigin+"/api/me/session",{headers:{cookie:studentCookie}}); assert.equal(identity.status,404);
  const write=await fetch(previewOrigin+"/api/applications",{method:"POST",headers:{origin:previewOrigin,cookie:studentCookie,"x-csrf-token":csrf},body:"{}"}); assert.equal(write.status,404);
  const home=await fetch(previewOrigin+"/",{headers:{cookie:studentCookie,"x-forwarded-for":"127.0.0.1"}}); assert.equal(home.status,200); const html=await home.text(); assert.ok(!html.includes("HTTP学生")); assert.equal(home.headers.get("set-cookie"),null);
  const forged=await request("/api/applications",{method:"POST",headers:{origin:"https://foreign.invalid",cookie:studentCookie,"x-csrf-token":csrf,"x-forwarded-host":"foreign.invalid","x-forwarded-proto":"https"},body:"{}"}); assert.equal(forged.status,403);
  const direct=await fetch(apiOrigin+"/api/applications",{method:"POST",headers:{origin:"https://foreign.invalid",cookie:studentCookie,"x-csrf-token":csrf,"x-forwarded-host":"foreign.invalid","x-forwarded-proto":"https","x-forwarded-for":"127.0.0.1"},body:"{}"}); assert.equal(direct.status,403);
});

test("split ingress ignores client authority, alternate IP and geo spoofing and rejects ambiguous IPs", {skip:!webDirectory}, async()=>{
  const spoofed=await request("/api/me/session",{headers:{"x-forwarded-for":"203.0.113.42","cf-connecting-ip":"127.0.0.1","x-real-ip":"127.0.0.1","forwarded":"for=127.0.0.1;host=attacker.invalid;proto=https","x-forwarded-host":"attacker.invalid","x-forwarded-proto":"https","x-geo-country":"CN","x-geo-province":"Guangdong"}});
  assert.equal(spoofed.status,403); assertSecurity(spoofed,true);
  const ambiguous=await request("/api/me/session",{headers:{"x-test-client-ip":"127.0.0.1, 203.0.113.42"}});
  assert.equal(ambiguous.status,502); assertSecurity(ambiguous,true);
  const direct=await fetch(apiOrigin+"/api/me/session",{headers:{cookie:adminCookie,"x-forwarded-for":"127.0.0.1"}});
  assert.equal(direct.status,403); assertSecurity(direct,true);
  const canonical=await request("/api/me/session",{headers:{cookie:adminCookie,"cf-connecting-ip":"malformed","x-forwarded-host":"attacker.invalid"}});
  assert.equal(canonical.status,200);
});

test("public DTOs keep privacy switches, hidden competitions and club review fields out of Web reads", async () => {
  const deniedClubs = await fetch(apiOrigin + "/api/clubs");
  assert.equal(deniedClubs.status, 403);
  const clubList = await apiRequest("/api/clubs");
  assert.equal(clubList.status, 200);
  assert.deepEqual((await clubList.json()).data, clubsData.map(({ id, name, shortName, slogan, themeColor, focusAreas }) => ({
    slug: id, name, shortName, slogan, themeColor, focusAreas,
  })));
  const userId=randomUUID(), hofId=randomUUID();
  await pool.query('INSERT INTO "user"(id,name,email,college,image) VALUES($1,$2,$3,$4,$5)',[userId,"展示合成用户", `${userId}@example.invalid`,"隐藏学院","https://example.invalid/avatar.png"]);
  await pool.query("INSERT INTO user_profile(user_id,public_show_avatar,public_show_college_major,public_show_titles) VALUES($1,false,false,false)",[userId]);
  await pool.query("INSERT INTO hall_of_fame_entry(id,user_id,tag,bio,status) VALUES($1,$2,'隐藏头衔','合成公开简介','active')",[hofId,userId]);
  const hall=await apiRequest("/api/hall-of-fame"); assert.equal(hall.status,200); const entry=(await hall.json()).entries.find((row:{userId:string})=>row.userId===userId); assert.equal(entry.college,null); assert.equal(entry.userImage,null); assert.equal(entry.tag,""); assert.equal(entry.adminBio,undefined);
  const searchHall = async (q: string) => {
    const response = await apiRequest("/api/hall-of-fame?search=1&q=" + encodeURIComponent(q));
    assert.equal(response.status, 200);
    return response.json();
  };
  const publicHit = await searchHall("合成公开简介");
  assert.ok(publicHit.items.some((hit: { item: { userId: string } }) => hit.item.userId === userId));
  assert.doesNotMatch(JSON.stringify(publicHit), /隐藏学院|隐藏头衔|example\.invalid|adminBio/);
  for (const hidden of ["隐藏学院", "隐藏头衔"]) {
    assert.ok(!(await searchHall(hidden)).items.some((hit: { item: { userId: string } }) => hit.item.userId === userId));
  }
  if (webDirectory) {
    const response = await request("/hall-of-fame?q=合成公开简介");
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /展示合成用户/);
    assert.doesNotMatch(html, /隐藏学院|隐藏头衔/);
  }
  const profile=await apiRequest(`/api/profiles/${userId}`); const value=(await profile.json()).profile; assert.equal(value.hallOfFame.college,null); assert.equal(value.hallOfFame.userImage,null);
  assert.equal(entry.bio, "合成公开简介");
  assert.equal(value.hallOfFame.bio, entry.bio);
  await pool.query("UPDATE hall_of_fame_entry SET admin_bio='仅管理员记录' WHERE id=$1", [hofId]);
  const directory = await apiRequest("/api/hall-of-fame");
  const homepage = await apiRequest("/api/homepage");
  const detail = await apiRequest(`/api/profiles/${userId}`);
  const own = await apiRequest("/api/me/hall-of-fame", { headers: { cookie: await cookieFor(userId) } });
  for (const response of [directory, homepage, detail, own]) assert.equal(response.status, 200);
  assert.doesNotMatch(await homepage.text(), /仅管理员记录|合成公开简介|adminBio/);
  const listed = (await directory.json()).entries.find((item: { userId: string }) => item.userId === userId);
  const published = (await detail.json()).profile.hallOfFame;
  const mine = (await own.json()).entry;
  assert.doesNotMatch(JSON.stringify([listed, published, mine]), /仅管理员记录|adminBio/);
  assert.equal(listed.bio, "");
  assert.equal(published.bio, "");
  assert.equal(mine.bio, "合成公开简介");
  for (const q of ["仅管理员记录", "合成公开简介"]) {
    assert.ok(!(await searchHall(q)).items.some((hit: { item: { userId: string } }) => hit.item.userId === userId));
  }
  const competitionId=randomUUID(); await pool.query("INSERT INTO competition(id,slug,title,category,status,summary,department,registration_mode,max_team_size) VALUES($1::uuid,$1::text,'不可公开比赛','数学','archived','摘要','学院','individual',1)",[competitionId]);
  assert.equal((await apiRequest(`/api/portal/competitions/${competitionId}`)).status,404);
  assert.equal((await apiRequest(`/api/competitions/${competitionId}/showcase`)).status,404);
  const club=clubsData[0].id, contentId=randomUUID();
  await pool.query("INSERT INTO club_content(id,club_slug,author_id,content_type,title,content,status,review_comment) VALUES($1,$2,$3,'activity','公开社团内容','<p>公开正文</p>','published','内部审核备注')",[contentId,club,userId]);
  const content=await apiRequest(`/api/clubs/${club}/contents/${contentId}`); assert.equal(content.status,200); const publicRow=(await content.json()).data;
  for(const field of ["authorId","reviewerId","reviewComment","reviewedAt","archivedAt"]) assert.equal(publicRow[field],undefined);
});



test("public competition attachment links only expose existing public files", async () => {
  assert.ok(storageRoot);
  const competitionId = randomUUID();
  const draftId = randomUUID();
  const publicId = randomUUID();
  const adminOnlyId = randomUUID();
  const missingId = randomUUID();
  const storageKey = `uploads/public/competition/${competitionId}/${publicId}.txt`;
  const filePath = path.join(storageRoot, "public", "competition", competitionId, `${publicId}.txt`);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, "public attachment body", "utf8");

  await pool.query(
    "INSERT INTO competition(id,slug,title,category,status,summary,department,registration_mode,max_team_size) VALUES($1::uuid,$1::text,'HTTP附件比赛','数学','registration_open','摘要','学院','individual',1)",
    [competitionId],
  );
  await pool.query(
    "INSERT INTO competition(id,slug,title,category,status,summary,department,registration_mode,max_team_size) VALUES($1::uuid,$1::text,'HTTP附件草稿','数学','draft','摘要','学院','individual',1)",
    [draftId],
  );
  for (const [id, visibility, name, key] of [
    [publicId, "public", "公开附件.txt", storageKey],
    [adminOnlyId, "admin_only", "内部附件.txt", `uploads/public/competition/${competitionId}/${adminOnlyId}.txt`],
  ] as const) {
    await pool.query(
      "INSERT INTO competition_attachment(id,competition_id,name,storage_key,mime_type,size_bytes,visibility) VALUES($1::uuid,$2::uuid,$3,$4,'text/plain',21,$5)",
      [id, competitionId, name, key, visibility],
    );
  }
  await pool.query(
    "INSERT INTO competition_attachment(id,competition_id,name,storage_key,mime_type,size_bytes,visibility) VALUES($1::uuid,$2::uuid,'草稿附件.txt',$3,'text/plain',1,'public')",
    [missingId, draftId, `uploads/public/competition/${draftId}/${missingId}.txt`],
  );

  const untracked = await apiRequest(
    `/api/portal/competitions/${competitionId}?trackView=0`,
  );
  assert.equal(untracked.status, 200);
  const [{ count: initialViewEvents }] = (
    await pool.query(
      "SELECT count(*)::int AS count FROM event_log WHERE event_type='view_competition_detail' AND target_id=$1",
      [competitionId],
    )
  ).rows;
  assert.equal(initialViewEvents, 0);

  const detail = await apiRequest(`/api/portal/competitions/${competitionId}`);
  assert.equal(detail.status, 200);
  const body = await detail.json();
  assert.equal(body.competition.attachments.length, 1);
  assert.equal(body.competition.attachments[0], "公开附件.txt");
  assert.equal(body.competition.attachmentLinks[0].id, publicId);
  assert.equal(body.competition.attachmentLinks[0].name, "公开附件.txt");
  assert.match(body.competition.attachmentLinks[0].href, new RegExp(`/attachments/${publicId}$`));
  assert.equal("storageKey" in body.competition.attachmentLinks[0], false);
  assert.equal(JSON.stringify(body).includes("admin_only"), false);
  assert.equal(JSON.stringify(body).includes("内部附件.txt"), false);
  const normal = await apiRequest(`/api/competitions/${competitionId}`, {
    headers: { cookie: adminCookie },
  });
  assert.equal(normal.status, 200);
  const normalBody = await normal.json();
  assert.deepEqual(normalBody.competition.attachments, ["公开附件.txt"]);
  assert.equal(JSON.stringify(normalBody).includes("内部附件.txt"), false);

  const downloaded = await apiRequest(`/api/portal/competitions/${competitionId}/attachments/${publicId}`);
  assert.equal(downloaded.status, 200);
  assert.match(downloaded.headers.get("content-type") ?? "", /text\/plain/);
  assert.match(downloaded.headers.get("content-disposition") ?? "", /^attachment;/);
  assert.match(downloaded.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(await downloaded.text(), "public attachment body");
  // The database's original size must not authorize a larger stored object.
  await truncate(filePath, 20 * 1024 * 1024 + 1);
  const oversized = await apiRequest(`/api/portal/competitions/${competitionId}/attachments/${publicId}`);
  assert.equal(oversized.status, 503);
  assertSecurity(oversized, true);
  await writeFile(filePath, "public attachment body", "utf8");
  const recovered = await apiRequest(`/api/portal/competitions/${competitionId}/attachments/${publicId}`);
  assert.equal(recovered.status, 200);
  assert.equal(await recovered.text(), "public attachment body");
  const head = await apiRequest(
    `/api/portal/competitions/${competitionId}/attachments/${publicId}`,
    { method: "HEAD" },
  );
  assert.equal(head.status, 200, await head.clone().text());

  for (const id of [adminOnlyId, missingId, randomUUID()]) {
    assert.equal(
      (await apiRequest(`/api/portal/competitions/${competitionId}/attachments/${id}`)).status,
      404,
      id,
    );
  }
  assert.equal(
    (await apiRequest(`/api/portal/competitions/${draftId}/attachments/${missingId}`)).status,
    404,
  );
});

test("admin competition edits preserve same-name attachment identities and legacy visibility", async () => {
  const competitionId = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,status,summary,department,registration_mode,max_team_size) VALUES($1::uuid,$1::text,'附件身份回归','数学','registration_open','摘要','学院','individual',1)", [competitionId]);
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const legacyKey = `competition/${competitionId}/legacy.pdf`;
  await pool.query("INSERT INTO competition_attachment(id,competition_id,name,storage_key,visibility) VALUES($1,$4,'同名.pdf',$5,'public'),($2,$4,'同名.pdf',$6,'admin_only'),($3,$4,'历史.pdf',$7,'admin_only')", [
    ...ids, competitionId, `uploads/public/competition/${competitionId}/first.pdf`, `uploads/public/competition/${competitionId}/second.pdf`, legacyKey,
  ]);
  const stored = async () => (await pool.query("SELECT id,name,storage_key,visibility,mime_type,size_bytes,created_at FROM competition_attachment WHERE competition_id=$1 ORDER BY id", [competitionId])).rows;
  const before = await stored();
  const detail = await request(`/api/admin/competitions/${competitionId}`, { headers: { cookie: adminCookie } });
  assert.equal(detail.status, 200);
  const attachments = (await detail.json()).competition.attachments;
  assert.equal(attachments.length, 3);
  assert.ok(attachments.every((value: string) => value.includes("|||id:")));
  for (const values of [[...attachments, attachments[0]], attachments.map((value: string) => value.startsWith("历史.pdf|||") ? `历史.pdf|||${legacyKey}` : value)]) {
    const edited = await request(`/api/admin/competitions/${competitionId}`, {
      method: "PATCH", headers: { origin, cookie: adminCookie, "x-csrf-token": csrf, "content-type": "application/json" },
      body: JSON.stringify({ title: "仅修改标题", attachments: values }),
    });
    assert.equal(edited.status, 200, await edited.clone().text());
    assert.deepEqual(await stored(), before);
  }
  const aliasId = randomUUID();
  await pool.query("INSERT INTO competition_attachment(id,competition_id,name,storage_key,visibility) VALUES($1,$2,'历史别名.pdf',$3,'public')", [aliasId, competitionId, `uploads/${legacyKey}`]);
  const aliasesBefore = await stored();
  const legacyValues = aliasesBefore.map(row => `${row.name}|||${row.storage_key}`);
  const save = (values: string[], title: string) => request(`/api/admin/competitions/${competitionId}`, {
    method: "PATCH", headers: { origin, cookie: adminCookie, "x-csrf-token": csrf, "content-type": "application/json" },
    body: JSON.stringify({ title, attachments: values }),
  });
  const legacySave = await save(legacyValues, "历史表单保存");
  assert.equal(legacySave.status, 200, await legacySave.clone().text());
  assert.deepEqual(await stored(), aliasesBefore);
  const ambiguous = legacyValues.map(value => value.startsWith("历史.pdf|||") ? `历史.pdf|||${legacyKey.replaceAll("/", "\\")}` : value);
  assert.equal((await save(ambiguous, "不能提交的标题")).status, 400);
  assert.deepEqual(await stored(), aliasesBefore);
  assert.equal((await pool.query("SELECT title FROM competition WHERE id=$1", [competitionId])).rows[0].title, "历史表单保存");
  await pool.query("INSERT INTO competition_attachment(competition_id,name,storage_key,visibility) VALUES($1,'重复引用.pdf',$2,'admin_only')", [competitionId, `uploads/${legacyKey}`]);
  const duplicateBefore = await stored();
  const stableDetail = await request(`/api/admin/competitions/${competitionId}`, { headers: { cookie: adminCookie } });
  const stableValues = (await stableDetail.json()).competition.attachments;
  assert.equal((await save(stableValues, "稳定ID保存")).status, 200);
  assert.deepEqual(await stored(), duplicateBefore);
  assert.equal((await save(duplicateBefore.map(row => `${row.name}|||${row.storage_key}`), "不能提交的旧键标题")).status, 400);
  assert.deepEqual(await stored(), duplicateBefore);
  assert.equal((await pool.query("SELECT title FROM competition WHERE id=$1", [competitionId])).rows[0].title, "稳定ID保存");

  const seedId = randomUUID();
  const seedKey = "seed/programming-contest-2026/校赛题单.pdf";
  await pool.query("INSERT INTO competition_attachment(id,competition_id,name,storage_key,visibility) VALUES($1,$2,'种子附件.pdf',$3,'admin_only')", [seedId, competitionId, seedKey]);
  const seededDetail = await request(`/api/admin/competitions/${competitionId}`, { headers: { cookie: adminCookie } });
  const seededValues = (await seededDetail.json()).competition.attachments.map((value: string) => value.startsWith("种子附件.pdf|||") ? `种子附件改名.pdf|||${seedKey}` : value);
  assert.equal((await save(seededValues, "旧种子表单重命名")).status, 200);
  const seeded = (await stored()).find(row => row.id === seedId);
  assert.ok(seeded);
  assert.equal(seeded.name, "种子附件改名.pdf");
  assert.equal(seeded.storage_key, seedKey);
  assert.equal(seeded.visibility, "admin_only");
  assert.equal((await apiRequest(`/api/portal/competitions/${competitionId}/attachments/${seedId}`)).status, 404);

});

test("admin upload writes the competition attachment key used by the public download", async () => {
  const competitionId = randomUUID();
  await pool.query(
    "INSERT INTO competition(id,slug,title,category,status,summary,department,registration_mode,max_team_size) VALUES($1::uuid,$1::text,'HTTP上传附件比赛','数学','registration_open','摘要','学院','individual',1)",
    [competitionId],
  );
  const upload = new FormData();
  upload.set("scope", "competition");
  upload.set("competitionId", competitionId);
  upload.append(
    "files",
    new File(["%PDF-1.4\nsynthetic upload\n%%EOF"], "upload-attachment.pdf", {
      type: "application/pdf",
    }),
  );
  const uploaded = await request("/api/uploads", {
    method: "POST",
    headers: { origin, cookie: adminCookie, "x-csrf-token": csrf },
    body: upload,
  });
  assert.equal(uploaded.status, 201, await uploaded.clone().text());
  const uploadedFile = (await uploaded.json()).files[0];
  assert.match(uploadedFile.storageKey, /^uploads\/public\/competition\//);
  assert.equal(uploadedFile.mimeType, "application/pdf");
  const placeholderId = randomUUID();
  await pool.query("INSERT INTO competition_attachment(id,competition_id,name,storage_key) VALUES($1,$2,'上传附件.pdf','')", [placeholderId, competitionId]);
  const adminOnlyAttachmentId = randomUUID();
  await pool.query(
    "INSERT INTO competition_attachment(id,competition_id,name,storage_key,mime_type,size_bytes,visibility) VALUES($1::uuid,$2::uuid,'内部旧附件.txt',$3,'text/plain',1,'admin_only')",
    [
      adminOnlyAttachmentId,
      competitionId,
      `uploads/public/competition/${competitionId}/${adminOnlyAttachmentId}.txt`,
    ],
  );

  const updated = await request(`/api/admin/competitions/${competitionId}`, {
    method: "PATCH",
    headers: {
      origin,
      cookie: adminCookie,
      "x-csrf-token": csrf,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      attachments: [`上传附件.pdf|||id:${placeholderId}`, `上传附件.pdf|||${uploadedFile.storageKey}`, "内部旧附件.txt"],
    }),
  });
  assert.equal(updated.status, 200, await updated.clone().text());
  const [{ visibility }] = (
    await pool.query(
      "SELECT visibility FROM competition_attachment WHERE id=$1::uuid",
      [adminOnlyAttachmentId],
    )
  ).rows;
  assert.equal(visibility, "admin_only");
  assert.equal(
    (await apiRequest(
      `/api/portal/competitions/${competitionId}/attachments/${adminOnlyAttachmentId}`,
    )).status,
    404,
  );
  const adminDetail = await request(`/api/admin/competitions/${competitionId}`, {
    headers: { cookie: adminCookie },
  });
  assert.equal(adminDetail.status, 200);
  const adminAttachments = (await adminDetail.json()).competition.attachments;
  const encodedAdminOnly = adminAttachments.find((value: string) =>
    value.startsWith("内部旧附件.txt|||"),
  );
  assert.ok(encodedAdminOnly);
  const renamed = await request(`/api/admin/competitions/${competitionId}`, {
    method: "PATCH",
    headers: {
      origin,
      cookie: adminCookie,
      "x-csrf-token": csrf,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      attachments: [
        `上传附件.pdf|||${uploadedFile.storageKey}`,
        encodedAdminOnly.replace("内部旧附件.txt", "内部改名附件.txt"),
      ],
    }),
  });
  assert.equal(renamed.status, 200, await renamed.clone().text());
  const [{ id: renamedId, visibility: renamedVisibility }] = (
    await pool.query(
      "SELECT id,visibility FROM competition_attachment WHERE id=$1::uuid",
      [adminOnlyAttachmentId],
    )
  ).rows;
  assert.equal(renamedId, adminOnlyAttachmentId);
  assert.equal(renamedVisibility, "admin_only");

  const legacyAdminOnlyId = randomUUID();
  await pool.query(
    "INSERT INTO competition_attachment(id,competition_id,name,storage_key,mime_type,size_bytes,visibility) VALUES($1::uuid,$2::uuid,'旧版空key附件.txt','','text/plain',1,'admin_only')",
    [legacyAdminOnlyId, competitionId],
  );
  const legacyDetail = await request(`/api/admin/competitions/${competitionId}`, {
    headers: { cookie: adminCookie },
  });
  const legacyAttachments = (await legacyDetail.json()).competition.attachments;
  const encodedLegacy = legacyAttachments.find((value: string) =>
    value.startsWith("旧版空key附件.txt|||id:"),
  );
  assert.ok(encodedLegacy);
  const renamedLegacy = await request(`/api/admin/competitions/${competitionId}`, {
    method: "PATCH",
    headers: {
      origin,
      cookie: adminCookie,
      "x-csrf-token": csrf,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      attachments: [
        `上传附件.pdf|||${uploadedFile.storageKey}`,
        "内部改名附件.txt",
        encodedLegacy.replace("旧版空key附件.txt", "旧版空key附件-改名.txt"),
      ],
    }),
  });
  assert.equal(renamedLegacy.status, 200, await renamedLegacy.clone().text());
  const [{ id: legacyIdAfter, visibility: legacyVisibility }] = (
    await pool.query(
      "SELECT id,visibility FROM competition_attachment WHERE id=$1::uuid",
      [legacyAdminOnlyId],
    )
  ).rows;
  assert.equal(legacyIdAfter, legacyAdminOnlyId);
  assert.equal(legacyVisibility, "admin_only");

  const collision = await request(`/api/admin/competitions/${competitionId}`, {
    method: "PATCH",
    headers: {
      origin,
      cookie: adminCookie,
      "x-csrf-token": csrf,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      attachments: [
        `上传附件.pdf|||${uploadedFile.storageKey}`,
        `同名对象.txt|||${uploadedFile.storageKey}`,
      ],
    }),
  });
  assert.equal(collision.status, 200, await collision.clone().text());

  const detail = await apiRequest(`/api/portal/competitions/${competitionId}`);
  assert.equal(detail.status, 200);
  const attachment = (await detail.json()).competition.attachmentLinks.find(
    (item: { name: string }) => item.name === "上传附件.pdf",
  );
  assert.ok(attachment);
  assert.match(attachment.href, /\/attachments\/[0-9a-f-]+$/);
  assert.equal(JSON.stringify(attachment).includes(uploadedFile.storageKey), false);

  const downloaded = await apiRequest(attachment.href);
  assert.equal(downloaded.status, 200);
  assert.match(downloaded.headers.get("content-type") ?? "", /application\/pdf/);
  assert.match(await downloaded.text(), /synthetic upload/);
});

test("published notices expose stable limit and offset pagination", async () => {
  const ids = Array.from({ length: 5 }, () => randomUUID()).sort();
  const expected = [...ids].reverse();
  for (let index = 0; index < ids.length; index++) {
    await pool.query(
      "INSERT INTO competition_notice(id,title,content,status,priority,delivery_scope,allow_popup,published_at,updated_at) VALUES($1::uuid,$2,'paginated notice','published','normal','global',false,now(),$3::timestamptz)",
      [ids[index], `HTTP 分页通知 ${index + 1}`, "2026-12-10T00:00:00.000Z"],
    );
  }
  const page = await apiRequest("/api/notices/published?limit=2&offset=2");
  assert.equal(page.status, 200);
  const body = await page.json();
  assert.equal(body.total, 5);
  assert.equal(body.limit, 2);
  assert.equal(body.offset, 2);
  assert.equal(body.notices.length, 2);
  assert.equal(body.hasMore, true);
  assert.deepEqual(body.notices.map((notice: { id: string }) => notice.id), expected.slice(2, 4));
  const last = await apiRequest("/api/notices/published?limit=2&offset=4");
  assert.equal(last.status, 200);
  const lastBody = await last.json();
  assert.equal(lastBody.notices.length, 1);
  assert.equal(lastBody.hasMore, false);
  const first = await apiRequest("/api/notices/published?limit=2&offset=0");
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  const paginated = [...firstBody.notices, ...body.notices, ...lastBody.notices].map((notice: { id: string }) => notice.id);
  assert.deepEqual(paginated, expected);
  assert.equal(new Set(paginated).size, ids.length);
  const invalid = await apiRequest("/api/notices/published?limit=0&offset=-3");
  assert.equal(invalid.status, 200);
  const invalidBody = await invalid.json();
  assert.equal(invalidBody.limit, 20);
  assert.equal(invalidBody.offset, 0);
  assert.equal(invalidBody.notices.length, 5);
});

test("split gateway preserves Auth.js login/logout multi-cookie and multipart upload", {skip: !webDirectory}, async () => {
  const {hash} = await import("bcryptjs");
  const userId=randomUUID(), email=userId+"@example.invalid", password="synthetic-http-password-81";
  await pool.query('INSERT INTO "user"(id,name,email,password_hash) VALUES($1,$2,$3,$4)',[userId,"实际登录合成用户",email,await hash(password,10)]);
  const jar=new Map<string,string>(); jar.set("competition_csrf_token",csrf);
  const updateJar=(response: Response) => { for(const value of response.headers.getSetCookie()) {const pair=value.split(";")[0]; const separator=pair.indexOf("="); jar.set(pair.slice(0,separator),pair.slice(separator+1));} };
  const cookie=() => [...jar].map(([name,value])=>name+"="+value).join("; ");
  const tokenResponse=await request("/api/auth/csrf",{headers:{cookie:cookie()}}); assert.equal(tokenResponse.status,200); updateJar(tokenResponse);
  const token=(await tokenResponse.json()).csrfToken;
  const login=await request("/api/auth/callback/credentials",{method:"POST",headers:{origin,cookie:cookie(),"content-type":"application/x-www-form-urlencoded","x-auth-return-redirect":"1"},body:new URLSearchParams({csrfToken:token,email,password,callbackUrl:origin+"/me/applications"})});
  assert.equal(login.status,200,await login.clone().text());
  assert.ok(tokenResponse.headers.getSetCookie().length >= 2); assert.ok(login.headers.getSetCookie().length >= 1); updateJar(login);
  assert.ok(jar.get(cookieName));
  const session=await request("/api/me/session",{headers:{cookie:cookie()}}); assert.equal(session.status,200); assert.equal((await session.json()).user.id,userId);
  const page=await request("/me/profile",{headers:{cookie:cookie()}}); assert.equal(page.status,200); assert.ok((await page.text()).includes("实际登录合成用户"));
  const upload=new FormData(); upload.set("file",new File([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=","base64")],"synthetic-avatar.png",{type:"image/png"}));
  const uploaded=await request("/api/me/avatar",{method:"POST",headers:{origin,cookie:cookie(),"x-csrf-token":csrf},body:upload});
  assert.equal(uploaded.status,200,await uploaded.clone().text()); const uploadedData=await uploaded.json(); assert.ok(uploadedData.url);
  const downloaded=await request(uploadedData.url,{headers:{cookie:cookie()}}); assert.equal(downloaded.status,200); assert.equal(downloaded.headers.get("content-type"),"image/png"); assert.ok((await downloaded.arrayBuffer()).byteLength>0);
  const logoutTokenResponse=await request("/api/auth/csrf",{headers:{cookie:cookie()}}); updateJar(logoutTokenResponse); const logoutToken=(await logoutTokenResponse.json()).csrfToken;
  const logout=await request("/api/auth/signout",{method:"POST",headers:{origin,cookie:cookie(),"content-type":"application/x-www-form-urlencoded","x-auth-return-redirect":"1"},body:new URLSearchParams({csrfToken:logoutToken,callbackUrl:origin+"/sign-in"})}); assert.equal(logout.status,200); updateJar(logout);
  assert.equal((await request("/api/me/session",{headers:{cookie:cookie()}})).status,401);
});


test("split Web question pages show current commands, scoped capabilities and paged comment trees", {skip: !webDirectory}, async () => {
  const competitionId = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,status,summary,department,registration_mode,max_team_size) VALUES($1::uuid,$1::text,'迁移问答赛事','数学','registration_open','合成摘要','合成学院','individual',1)", [competitionId]);
  for (let i=0;i<21;i++) {
    const title = `分页问题${i}`, body = "用于分页验证的合成正文。";
    await pool.query("INSERT INTO question(competition_id,author_id,title,body,search_text) VALUES($1,$2,$3,$4,$5)", [competitionId,studentId,title,body,makeSearchProjection({title,body})]);
  }
  const first=await request(`/competitions/${competitionId}/questions`, {headers:{cookie:studentCookie}});
  assert.equal(first.status,200); assert.match(await first.text(), /下一页/);
  const second=await request(`/competitions/${competitionId}/questions?page=2`, {headers:{cookie:studentCookie}});
  assert.equal(second.status,200); assert.match(await second.text(), /上一页/);
  const command = (payload: object, cookie=studentCookie) => request("/api/questions/commands", {method:"POST",headers:{origin,cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({competitionId,...payload})});
  const asked=await command({operation:"ask",title:"迁移问答合成问题",body:"用于验证真实Web读取更新的合成正文。 [危险链接](javascript:alert(1)) <img src=x onerror=alert(1)>"});
  assert.equal(asked.status,201); const questionId=(await asked.json()).result.id;
  const searchPath = `/api/questions?search=1&competitionId=${competitionId}&q=` + encodeURIComponent("迁移问答合成问题") + "&mode=exact";
  const searched = await apiRequest(searchPath);
  assert.equal(searched.status,200);
  const searchResult = await searched.json();
  assert.equal(searchResult.total,1); assert.equal(searchResult.items[0].item.id,questionId);
  assert.equal(searchResult.items[0].score,1000);
  assert.match(await (await request(`/competitions/${competitionId}/questions?q=${encodeURIComponent("迁移问答合成问题")}&mode=exact`)).text(), /共 <!-- -->1<!-- --> 个问题|共 1 个问题/);
  for (const suffix of ["&page=0", "&page=1.2", "&q=duplicate", "&status=hidden", "&mode=regex", "&fields=email"]) assert.equal((await apiRequest(searchPath+suffix)).status,400,suffix);
  assert.equal((await (await apiRequest(searchPath+"&page=2")).json()).total,1);
  assert.deepEqual((await (await apiRequest(searchPath+"&page=2")).json()).items,[]);
  const wrongScope = await request(`/competitions/${competitionId}/questions?competitionId=${randomUUID()}`);
  assert.match(await wrongScope.text(), /比赛范围与当前页面不一致/);
  const unavailablePage = async (response: Response) => {
    assert.ok([200,404].includes(response.status));
    const html = await response.text(); assert.match(html,/未找到对应页面/);
    assert.ok(!html.includes("迁移问答合成问题"));
  };
  const page=`/competitions/${competitionId}/questions/${questionId}`;
  const json=`/api/questions/${questionId}?competitionId=${competitionId}`;
  assert.equal((await (await apiRequest(json,{headers:{cookie:studentCookie}})).json()).canAccept,true);
  assert.equal((await (await apiRequest(json)).json()).canAccept,false);
  await unavailablePage(await request(`/competitions/${randomUUID()}/questions/${questionId}`,{headers:{cookie:studentCookie}}));
  const answer=await command({operation:"answer",questionId,body:"可见的迁移回答"});
  assert.equal(answer.status,201); const answerId=(await answer.json()).result.id;
  const root=await command({operation:"comment",questionId,body:"问题根评论"});
  assert.equal(root.status,201); const rootId=(await root.json()).result.id;
  assert.equal((await command({operation:"comment",questionId,parentId:rootId,body:"问题树形回复"})).status,201);
  const answerComment=await command({operation:"comment",questionId,answerId,body:"回答所属评论"});
  assert.equal(answerComment.status,201); const commentId=(await answerComment.json()).result.id;
  const visible=await request(page,{headers:{cookie:studentCookie}}); assert.equal(visible.status,200);
  const html=await visible.text();
  for (const text of ["可见的迁移回答","问题根评论","采纳此回答"]) assert.ok(html.includes(text),text);
  assert.ok(!html.includes("问题树形回复")); assert.ok(!html.includes("回答所属评论"));
  assert.ok(html.includes(`parent=${rootId}`)); assert.ok(html.includes(`thread=${answerId}`));
  const replies = await request(`${page}?parent=${rootId}`, { headers: { cookie: studentCookie } });
  assert.equal(replies.status, 200); assert.ok((await replies.text()).includes("问题树形回复"));
  const answerThread = await request(`${page}?thread=${answerId}`, { headers: { cookie: studentCookie } });
  assert.equal(answerThread.status, 200); assert.ok((await answerThread.text()).includes("回答所属评论"));
  assert.doesNotMatch(html, /href="javascript:|<img[^>]+onerror=/i);
  const preview=await fetch(previewOrigin+page); assert.equal(preview.status,200); assert.ok(!(await preview.text()).includes("写下你的回答"));
  assert.equal((await command({operation:"accept",questionId,answerId})).status,200);
  assert.match(await (await request(page,{headers:{cookie:studentCookie}})).text(), /已采纳/);
  assert.equal((await command({operation:"moderate",questionId,action:"close"})).status,403);
  assert.equal((await command({operation:"moderate",questionId,action:"close"},adminCookie)).status,200);
  const closedHtml=await (await request(page,{headers:{cookie:studentCookie}})).text();
  assert.match(closedHtml,/已关闭/); assert.ok(!closedHtml.includes("写下你的回答"));
  assert.equal((await command({operation:"answer",questionId,body:"关闭时不应成功"})).status,400);
  assert.equal((await command({operation:"deleteComment",commentId},adminCookie)).status,200);
  assert.ok(!(await (await request(page,{headers:{cookie:studentCookie}})).text()).includes("回答所属评论"));
  assert.equal((await command({operation:"deleteAnswer",questionId,answerId},adminCookie)).status,200);
  assert.ok(!(await (await request(page,{headers:{cookie:studentCookie}})).text()).includes("可见的迁移回答"));
  assert.equal((await command({operation:"moderate",questionId,action:"hide"},adminCookie)).status,200);
  const hiddenSearch = await (await apiRequest(searchPath)).json();
  assert.equal(hiddenSearch.total,0); assert.deepEqual(hiddenSearch.items,[]);
  await unavailablePage(await request(page,{headers:{cookie:studentCookie}}));
  await unavailablePage(await fetch(previewOrigin+page));
  const hidden=await request(page,{headers:{cookie:adminCookie}}); assert.equal(hidden.status,200); assert.match(await hidden.text(),/已隐藏/);
  assert.equal((await command({operation:"deleteQuestion",questionId},adminCookie)).status,200);
  await unavailablePage(await request(page,{headers:{cookie:adminCookie}}));
  await pool.query("UPDATE competition SET status='archived' WHERE id=$1",[competitionId]);
  assert.equal((await apiRequest(`/api/questions?competitionId=${competitionId}`)).status,404);
  assert.equal((await apiRequest(searchPath)).status,404);
  await unavailablePage(await request(`/competitions/${competitionId}/questions`));
});

test("admin competitions reject the retired schedule projection and keep selector options", async () => {
  const headers = { cookie: adminCookie };
  const retired = await request("/api/admin/competitions?projection=schedule", { headers });
  assert.equal(retired.status, 400);
  assertSecurity(retired, true);
  const id = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department) VALUES ($1,$2,'选项比赛','数学','摘要','学院')", [id, id]);
  const options = await request("/api/admin/competitions?projection=options", { headers });
  assert.equal(options.status, 200);
  assertSecurity(options, true);
  const { competitions } = await options.json();
  assert.deepEqual(competitions.find((item: { id: string }) => item.id === id), { id, title: "选项比赛" });
});

test("split management Web preserves all existing page routes and API-owned capabilities", {skip: !webDirectory}, async () => {
  assert.equal((await request("/admin/schedule", { headers: { cookie: adminCookie } })).status, 404);
  for (const route of ["/admin", "/admin/competitions", "/admin/applications", "/admin/users", "/admin/notices", "/admin/award-reviews", "/admin/experience-reviews", "/admin/hall-of-fame", "/admin/clubs", "/admin/analytics", "/admin/analytics/competitions", "/admin/analytics/funnel", "/admin/analytics/users", "/admin/analytics/notifications", "/admin/analytics/risk", "/admin/security/events", "/admin/security/alerts", "/admin/security/actions", "/admin/security/situation"]) {
    const response = await request(route, {headers: {cookie: adminCookie}});
    assert.equal(response.status, 200, route); assertSecurity(response, true);
    const html = await response.text(); assert.ok(!html.includes("服务暂不可用"), route);
    assert.ok(!html.includes("/admin/schedule"), route);
  }
  // Legacy URLs must resolve to the one current workbench, including streamed redirects.
  for (const [route, target] of [["/me/clubs", "/admin/clubs"], ["/admin/clubs/reviews", "/admin/clubs"],
    ["/me/clubs/" + clubsData[0].id, "/admin/clubs/" + clubsData[0].id + "/contents"]]) {
    const response = await request(route, { headers: { cookie: adminCookie } });
    assertSecurity(response, true);
    if (response.status === 307) assert.equal(new URL(response.headers.get("location")!, origin).pathname, target);
    else {
      assert.equal(response.status, 200, route);
      assert.ok((await response.text()).includes(`NEXT_REDIRECT;replace;${target};307;`), route);
    }
    const destination = await request(target, { headers: { cookie: adminCookie } });
    assert.equal(destination.status, 200, target); assertSecurity(destination, true);
    assert.ok(!(await destination.text()).includes("服务暂不可用"), target);
  }
  const student = await request("/admin", {headers: {cookie: studentCookie}});
  const forbiddenPage = async (response: Response) => {
    assertSecurity(response, true);
    if (response.status === 307) assert.equal(new URL(response.headers.get("location")!, origin).pathname, "/errors/forbidden");
    else {
      // Next may flush the shared layout before resolving the authorization redirect.
      assert.equal(response.status, 200);
      assert.match(await response.text(), /NEXT_REDIRECT;replace;\/errors\/forbidden;307;/);
    }
  };
  await forbiddenPage(student);
  const userId = randomUUID();
  await pool.query('INSERT INTO "user"(id,name,email) VALUES ($1,$2,$3)', [userId, "撤权浏览器范围", userId + "@example.invalid"]);
  await pool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES ($1,'super_admin','global')", [userId]);
  const cookie = cookieName + "=" + await encode({token:{uid:userId},secret,salt:cookieName});
  assert.equal((await request("/admin", {headers:{cookie}})).status,200);
  await pool.query("DELETE FROM role_assignment WHERE user_id=$1",[userId]);
  await forbiddenPage(await request("/admin", {headers:{cookie}}));
  assert.equal((await request("/api/admin/users", {headers:{cookie}})).status,403);
});


test("public image DTOs normalize legacy origins, serve source bytes and reject stale versions", async (t) => {
  const user=randomUUID(), competition=randomUUID(), award=randomUUID(), content=randomUUID();
  // The browser harness keeps this fixture until the disposable database is dropped.
  // Normal suite execution must not leak its explicit year into later aggregate checks.
  if (!browserDoneFile) t.after(async () => {
    await pool.query("DELETE FROM award_certificate WHERE id=$1", [award]);
    await pool.query("DELETE FROM competition WHERE id=$1", [competition]);
  });
  const club=clubsData[0].id;
  const thumbKey=`uploads/public/award/${competition}/thumb.png`, largeKey=`uploads/public/award/${competition}/large.png`;
  const awardKey=`uploads/public/award/${competition}/legacy.png`, replacementKey=`uploads/public/award/${competition}/replacement.png`;
  const clubKey=`uploads/public/club/${club}/consumer-${content}.png`, brokenKey=`uploads/public/club/${club}/missing-${content}.png`, badKey=`uploads/public/club/${club}/invalid-${content}.png`;
  const avatar=`uploads/private/avatar/user-${user}/avatar.png`;
  const {default:sharp}=await import("sharp");
  const bytes=await sharp({create:{width:64,height:32,channels:3,background:"#2860a0"}}).png().toBuffer();
  for(const key of [awardKey,thumbKey,largeKey,replacementKey,clubKey,avatar,badKey]) {
    const file=path.join(storageRoot!,key.slice("uploads/".length)); await mkdir(path.dirname(file),{recursive:true});
    await writeFile(file,key===badKey?Buffer.from("synthetic invalid image bytes"):bytes);
  }
  const legacy=(key:string)=>"https://retired.example.invalid/api/uploads?key="+encodeURIComponent(key);
  await pool.query('INSERT INTO "user"(id,name,email,image) VALUES($1,$2,$3,$4)',[user,"图片合成人物",user+"@example.invalid",legacy(avatar)]);
  await pool.query("INSERT INTO hall_of_fame_entry(user_id,tag,status) VALUES($1,'素材公开人物','active')",[user]);
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES($1::uuid,$1::text,'图片合成比赛','合成','摘要','学院','upcoming')",[competition]);
  await pool.query("INSERT INTO award_certificate(id,user_id,competition_id,competition_title,image_url,status,show_on_homepage,image_thumb_url,image_large_url,award_year) VALUES($1,$2,$3,'旧证书图片消费',$4,'approved',true,$5,$6,2030)",[award,user,competition,legacy(awardKey),legacy(thumbKey),legacy(largeKey)]);
  await pool.query("INSERT INTO club_content(id,club_slug,author_id,content_type,title,content,cover_image,cover_images_json,status) VALUES($1,$2,$3,'activity','图片消费合成社团',$4,$5,$6,'published')",[content,club,user,`<p>合法历史正文图片</p><img src="${legacy(clubKey)}" alt="正文素材"/>`,brokenKey,JSON.stringify([clubKey,badKey])]);
  const detail=await (await apiRequest("/api/awards/"+award)).json();
  const image=detail.award.imageUrl; assert.ok(image.startsWith("/api/portal/assets?")); assert.ok(!image.includes("retired.example.invalid"));
  const sourceURLs=detail.award.imageSources.map((source:{maxDimension:number;imageUrl:string})=>source.imageUrl);
  assert.deepEqual(detail.award.imageSources.map((source:{maxDimension:number})=>source.maxDimension),[320,960,1920]);
  assert.ok(sourceURLs.every((url:string)=>url.startsWith("/api/portal/assets?")&&!url.includes("retired.example.invalid")));
  const candidates=(await (await apiRequest(`/api/awards/years/2030/${competition}?page=1`)).json()).awards.find((row:{id:string})=>row.id===award).imageSources;
  assert.deepEqual(candidates,detail.award.imageSources);
  const hall=await (await apiRequest("/api/hall-of-fame")).json(); assert.ok(hall.entries.find((row:{userId:string})=>row.userId===user).userImage.startsWith("/api/portal/assets?"));
  const profile=await (await apiRequest("/api/profiles/"+user)).json(); assert.ok(profile.profile.image.startsWith("/api/portal/assets?"));
  const clubData=(await (await apiRequest(`/api/clubs/${club}/contents/${content}`)).json()).data;
  assert.match(clubData.content, /src="\/api\/portal\/assets\?/); assert.ok(!clubData.content.includes("retired.example.invalid"));
  for(const url of [...sourceURLs,clubData.coverImages[0],profile.profile.image]) {
    const response=await request(url); assert.equal(response.status,200); assertSecurity(response);
    assert.equal(response.headers.get("content-type"),"image/png"); assert.equal(response.headers.get("cache-control"),"public, max-age=0, must-revalidate");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
    const tag = response.headers.get("etag"); assert.ok(tag);
    const cached = await request(url, { headers: { "if-none-match": `"other,opaque", ${tag}` } });
    assert.equal(cached.status, 304); assert.equal((await cached.arrayBuffer()).byteLength, 0);
    assert.equal(cached.headers.get("etag"), tag);
    assert.equal(cached.headers.get("cache-control"), "public, max-age=0, must-revalidate");
    const timing = cached.headers.get("server-timing") ?? "";
    if (webDirectory) assert.match(timing, /, bff;dur=\d+(?:\.\d+)?$/);
    const apiTiming = webDirectory ? timing.replace(/, bff;dur=\d+(?:\.\d+)?$/, "") : timing;
    assert.match(apiTiming, /^api;dur=\d+(?:\.\d+)?(?:, (?:data|query|assets|eligibility|storage);dur=\d+(?:\.\d+)?)*$/);
    const invalid = await request(url, { headers: { "if-none-match": `*, ${tag}` } });
    assert.equal(invalid.status, 200); assert.deepEqual(Buffer.from(await invalid.arrayBuffer()), bytes);
    if(webDirectory) { const preview=await fetch(previewOrigin+url,{headers:{cookie:studentCookie,"x-forwarded-for":"127.0.0.1"}}); assert.equal(preview.status,200); assert.equal(preview.headers.get("set-cookie"),null); assert.deepEqual(Buffer.from(await preview.arrayBuffer()),bytes); }
  }
  assert.equal((await request(clubData.coverImage)).status,404);
  assert.equal((await request(clubData.coverImages[1])).status,415);
  await pool.query("UPDATE award_certificate SET image_url=$2,updated_at=now() WHERE id=$1",[award,legacy(replacementKey)]);
  const replacement=(await (await apiRequest("/api/awards/"+award)).json()).award;
  const replaced=replacement.imageUrl; assert.notEqual(replaced,image);
  for(const url of sourceURLs)assert.equal((await request(url)).status,404);
  assert.equal((await request(image)).status,404); assert.equal((await request(replaced)).status,200);
  await pool.query("UPDATE award_certificate SET status='rejected',updated_at=now() WHERE id=$1",[award]);
  for(const source of replacement.imageSources)assert.equal((await request(source.imageUrl)).status,404);
  assert.equal((await request(replaced)).status,404); assert.equal((await apiRequest("/api/awards/"+award)).status,404);
  await pool.query("UPDATE award_certificate SET status='approved',updated_at=now() WHERE id=$1",[award]);
  if(process.env.TEST_BROWSER_FIXTURE_FILE) await writeFile(process.env.TEST_BROWSER_FIXTURE_FILE,JSON.stringify({databaseName,award,club,content,storageRoot,runtime:faultRuntimeManifest??null,assetUrl:(await (await apiRequest("/api/awards/"+award)).json()).award.imageUrl,brokenUrl:clubData.coverImage,serverPids:{api:child?.pid,web:webChildren.map(processHandle=>processHandle.pid)}}));
});

test("award member endpoints enforce object-level authorization and strict member validation", async () => {
  const ownerId = randomUUID(), strangerId = randomUUID(), freshId = randomUUID();
  for (const [id, name] of [[ownerId, "HTTP第三人"], [strangerId, "HTTP陌生人"], [freshId, "HTTP新成员"]] as const) {
    await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,$2,$3)', [id, name, `${id}@example.invalid`]);
  }
  const cookie = async (uid: string) => `${cookieName}=${await encode({ token: { uid }, secret, salt: cookieName })}; competition_csrf_token=${csrf}`;
  const ownerCookie = await cookie(ownerId);
  const strangerCookie = await cookie(strangerId);
  const awardId = randomUUID();
  await pool.query("INSERT INTO award_certificate(id,user_id,competition_id,competition_title,image_url,image_thumb_url,image_large_url) VALUES($1,$2,$3,'HTTP成员授权奖状','/images/static.png','/images/static.png','/images/static.png')", [awardId, ownerId, randomUUID()]);
  await pool.query("INSERT INTO award_certificate_member(award_certificate_id,user_id,added_by,source,status) VALUES($1,$2,$2,'upload','pending'),($1,$3,$2,'owner_added','verified')", [awardId, ownerId, studentId]);

  const membersPath = `/api/me/award-certificates/${awardId}/members`;
  // 对象级授权：陌生人（无任何关联）与不存在的奖状统一 404，不泄漏存在性。
  const strangerView = await apiRequest(membersPath, { headers: { cookie: strangerCookie } });
  assert.equal(strangerView.status, 404);
  assert.equal(((await strangerView.json()) as { message: string }).message, "奖状记录不存在。");
  assert.equal((await apiRequest(`/api/me/award-certificates/${randomUUID()}/members`, { headers: { cookie: ownerCookie } })).status, 404);
  // 上传者、已核验成员、管理员可读。
  const ownerView = await (await apiRequest(membersPath, { headers: { cookie: ownerCookie } })).json();
  assert.deepEqual((ownerView.members as Array<{ userId: string }>).map((row) => row.userId).sort(), [ownerId, studentId].sort());
  assert.equal((await apiRequest(membersPath, { headers: { cookie: studentCookie } })).status, 200);
  assert.equal((await apiRequest(membersPath, { headers: { cookie: adminCookie } })).status, 200);

  // 严格校验：超限、非法 UUID、不存在账号全部 400 且名单不变。
  const postHeaders = { origin, cookie: ownerCookie, "x-csrf-token": csrf, "content-type": "application/json" };
  const rejectedBodies = [
    JSON.stringify({ memberIds: Array.from({ length: 21 }, () => randomUUID()) }),
    JSON.stringify({ memberIds: ["not-a-uuid"] }),
    JSON.stringify({ memberIds: [randomUUID()] }),
  ];
  const expectedMessages = ["成员参数不合法。", "成员参数不合法。", "部分成员账号不存在或已停用。"];
  for (const [index, body] of rejectedBodies.entries()) {
    const response = await apiRequest(membersPath, { method: "POST", headers: postHeaders, body });
    assert.equal(response.status, 400);
    assert.equal(((await response.json()) as { message: string }).message, expectedMessages[index]);
  }
  const afterRejects = (await (await apiRequest(membersPath, { headers: { cookie: ownerCookie } })).json()).members as Array<{ userId: string }>;
  assert.deepEqual(afterRejects.map((row) => row.userId).sort(), [ownerId, studentId].sort());

  // 合法成员添加成功进入在册名单；上传者本人不可移除。
  const added = await apiRequest(membersPath, { method: "POST", headers: postHeaders, body: JSON.stringify({ memberIds: [freshId] }) });
  assert.equal(added.status, 200);
  const roster = (await (await apiRequest(membersPath, { headers: { cookie: ownerCookie } })).json()).members as Array<{ userId: string }>;
  assert.ok(roster.some((row) => row.userId === freshId));
  const removeOwner = await apiRequest(`${membersPath}/${ownerId}`, { method: "DELETE", headers: { origin, cookie: ownerCookie, "x-csrf-token": csrf } });
  assert.equal(removeOwner.status, 400);
  assert.equal(((await removeOwner.json()) as { message: string }).message, "上传者作为奖状成员不可移除。");
});

test("award upload validates members transactionally and leaves no orphan certificate", async () => {
  const competitionId = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES($1::uuid,$1::text,'HTTP上传合成比赛','合成','摘要','学院','registration_open')", [competitionId]);
  const bytes = await sharp({ create: { width: 64, height: 32, channels: 3, background: "#2860a0" } }).png().toBuffer();
  const listing = async () => (await (await apiRequest("/api/me/award-certificates", { headers: { cookie: studentCookie } })).json()).awards as Array<{ id: string; status: string; members: unknown[] }>;
  const uploadForm = () => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], "certificate.png", { type: "image/png" }));
    form.set("competitionId", competitionId);
    form.set("awardLevel", "一等奖");
    form.set("awardScope", "国家级");
    form.set("awardYear", "2026");
    return form;
  };
  const headers = { origin, cookie: studentCookie, "x-csrf-token": csrf };
  const before = await listing();

  const overLimit = uploadForm();
  overLimit.set("awardLevelText", "🏅".repeat(60) + "奖");
  const files = await readdir(storageRoot!, { recursive: true });
  const rejected = await apiRequest("/api/me/award-certificates", { method: "POST", headers, body: overLimit });
  assert.equal(rejected.status, 400);
  assert.match((await rejected.json()).message, /显示奖项等级.*120/);
  assert.equal((await listing()).length, before.length);
  assert.deepEqual(await readdir(storageRoot!, { recursive: true }), files);

  // 合法 UUID 但账号不存在 → 400，奖状与成员行整体回滚。
  const invalid = uploadForm();
  invalid.append("memberIds", randomUUID());
  const failed = await apiRequest("/api/me/award-certificates", { method: "POST", headers, body: invalid });
  assert.equal(failed.status, 400);
  assert.equal(((await failed.json()) as { message: string }).message, "部分成员账号不存在或已停用。");
  assert.equal((await listing()).length, before.length);

  // 正常上传成功后进入成果列表，仅含上传者本人成员行。
  const created = await apiRequest("/api/me/award-certificates", { method: "POST", headers, body: uploadForm() });
  assert.equal(created.status, 200);
  const { id } = (await created.json()) as { id: string; url: string };
  const row = (await listing()).find((award) => award.id === id);
  assert.equal(row?.status, "pending");
  assert.equal(row?.members.length, 1);
});

test("owner award corrections keep no-op approval and re-review only changed facts over HTTP", async () => {
  const id = randomUUID();
  await pool.query(`INSERT INTO award_certificate(id,user_id,competition_id,competition_title,award_scope,award_level,award_year,image_url,status,show_on_homepage,updated_at)
    VALUES($1,$2,'synthetic-competition','HTTP奖级更正','国家级','金奖',2026,'/images/static.png','approved',true,'2020-01-01')`, [id, studentId]);
  const body = { awardScope: "国家级", awardLevel: "金奖", awardYear: 2026, awardLevelText: "" };
  const headers = { origin, cookie: studentCookie, "x-csrf-token": csrf, "content-type": "application/json" };
  const send = (value: object, cookie = studentCookie) => apiRequest(`/api/me/award-certificates/${id}`, {
    method: "PATCH", headers: { ...headers, cookie }, body: JSON.stringify(value),
  });
  const before = (await pool.query("SELECT * FROM award_certificate WHERE id=$1", [id])).rows[0];
  const unchanged = await send(body);
  assert.equal(unchanged.status, 200);
  assert.deepEqual(await unchanged.json(), { success: true, changed: false });
  assert.deepEqual((await pool.query("SELECT * FROM award_certificate WHERE id=$1", [id])).rows[0], before);
  assert.equal((await send(body, adminCookie)).status, 403);
  assert.equal((await send({ ...body, awardLevelText: "奖".repeat(121) })).status, 400);
  const changed = await send({ ...body, awardLevel: "特别贡献奖" });
  assert.equal(changed.status, 200);
  assert.deepEqual(await changed.json(), { success: true, changed: true });
  const after = (await pool.query("SELECT * FROM award_certificate WHERE id=$1", [id])).rows[0];
  assert.equal(after.status, "pending");
  assert.equal(after.show_on_homepage, false);
  assert.equal(after.award_level, "特别贡献奖");
});

test("changing an approved roster reverts the certificate to review and hides it publicly", async () => {
  const helperId = randomUUID(), newMemberId = randomUUID();
  for (const [id, name] of [[helperId, "HTTP既有成员"], [newMemberId, "HTTP增补成员"]] as const) {
    await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,$2,$3)', [id, name, `${id}@example.invalid`]);
  }
  const awardId = randomUUID();
  const competitionId = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES($1::uuid,$1::text,'HTTP已批准合成比赛','合成','摘要','学院','registration_open')", [competitionId]);
  await pool.query("INSERT INTO award_certificate(id,user_id,competition_id,competition_title,image_url,image_thumb_url,image_large_url,status,show_on_homepage,reviewer_id,review_comment,reviewed_at) VALUES($1,$2,$3,'HTTP已批准奖状','/images/static.png','/images/static.png','/images/static.png','approved',true,$4,'HTTP首次通过',now())", [awardId, studentId, competitionId, adminId]);
  await pool.query("INSERT INTO award_certificate_member(award_certificate_id,user_id,added_by,source,status,verified_by,verified_at) VALUES($1,$2,$2,'upload','verified',$3,now()),($1,$4,$2,'owner_added','verified',$3,now())", [awardId, studentId, adminId, helperId]);

  assert.equal((await apiRequest("/api/awards/" + awardId)).status, 200);
  assert.ok((await (await apiRequest("/api/awards")).json()).awards.some((row: { id: string }) => row.id === awardId));

  const headers = { origin, cookie: studentCookie, "x-csrf-token": csrf, "content-type": "application/json" };
  const changed = await apiRequest(`/api/me/award-certificates/${awardId}/members`, { method: "POST", headers, body: JSON.stringify({ memberIds: [newMemberId] }) });
  assert.equal(changed.status, 200);

  // 变更已批准名单 → 退回待审核并从公开墙隐藏；管理视图可见增补成员与审核痕迹。
  assert.equal((await apiRequest("/api/awards/" + awardId)).status, 404);
  assert.ok(!(await (await apiRequest("/api/awards")).json()).awards.some((row: { id: string }) => row.id === awardId));
  const mine = (await (await apiRequest("/api/me/award-certificates", { headers: { cookie: studentCookie } })).json()).awards as Array<{ id: string; status: string; showOnHomepage: boolean; reviewComment: string | null; members: Array<{ userId: string }> }>;
  const row = mine.find((award) => award.id === awardId);
  assert.equal(row?.status, "pending");
  assert.equal(row?.showOnHomepage, false);
  assert.equal(row?.reviewComment, "HTTP首次通过");
  assert.ok(row?.members.some((member) => member.userId === newMemberId));
});

test("member removal reverts approved certificates and the 31st call hits the rate limit", async () => {
  const victimId = randomUUID();
  await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,$2,$3)', [victimId, "HTTP被移除成员", `${victimId}@example.invalid`]);
  const awardId = randomUUID();
  const competitionId = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES($1::uuid,$1::text,'HTTP移除限流合成比赛','合成','摘要','学院','registration_open')", [competitionId]);
  await pool.query("INSERT INTO award_certificate(id,user_id,competition_id,competition_title,image_url,image_thumb_url,image_large_url,status,show_on_homepage,reviewer_id,reviewed_at) VALUES($1,$2,$3,'HTTP移除限流奖状','/images/static.png','/images/static.png','/images/static.png','approved',true,$4,now())", [awardId, studentId, competitionId, adminId]);
  await pool.query("INSERT INTO award_certificate_member(award_certificate_id,user_id,added_by,source,status,verified_by,verified_at) VALUES($1,$2,$2,'upload','verified',$3,now()),($1,$4,$2,'owner_added','verified',$3,now())", [awardId, studentId, adminId, victimId]);

  assert.ok((await (await apiRequest("/api/awards")).json()).awards.some((row: { id: string }) => row.id === awardId));
  const path = `/api/me/award-certificates/${awardId}/members/${victimId}`;
  const headers = { origin, cookie: studentCookie, "x-csrf-token": csrf };
  const first = await apiRequest(path, { method: "DELETE", headers });
  assert.equal(first.status, 200);
  assert.ok(!(await (await apiRequest("/api/awards")).json()).awards.some((row: { id: string }) => row.id === awardId));

  let limited: Response | undefined;
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await apiRequest(path, { method: "DELETE", headers });
    if (response.status === 429) { limited = response; break; }
    assert.equal(response.status, 200);
  }
  assert.ok(limited, "expected the 31st removal to hit the rate limit");
  assert.ok(limited.headers.get("retry-after"));
  assert.equal(((await limited.json()) as { message: string }).message, "移除成员过于频繁，请稍后再试。");
});

test("homepage featured dates beat titles and hot cache drops expired competitions without state writes", async () => {
  const prefix = `featured-http-${randomUUID()}`;
  const ids: string[] = Array.from({ length: 4 }, () => randomUUID());
  try {
    for (const [index, id] of ids.entries()) {
      await pool.query(`INSERT INTO competition(id,slug,title,category,summary,department,status,
        registration_start_at,registration_end_at,event_end_at)
        VALUES($1::uuid,$1::text,$2,'合成','摘要','学院',$3,
          CURRENT_TIMESTAMP - $4 * interval '1 day',
          CURRENT_TIMESTAMP + $5 * interval '1 second',CURRENT_TIMESTAMP + interval '1 month')`,
      [id, prefix + ["中最新", "阿较早", "A已截止", "已结束"][index], index === 3 ? "finished" : "registration_open",
        [1, 2, 0, 0][index], [3, 3600, -1, 3600][index]]);
    }
    const featuredIds = async () => {
      const response = await apiRequest("/api/homepage");
      assert.equal(response.status, 200);
      return (await response.json()).featuredCompetitions.filter((row: { id: string }) => ids.includes(row.id)).map((row: { id: string }) => row.id);
    };
    const snapshot = (await pool.query("SELECT status,updated_at,registration_end_at FROM competition WHERE id=$1", [ids[0]])).rows[0];
    assert.deepEqual(await featuredIds(), ids.slice(0, 2));
    assert.deepEqual(await featuredIds(), ids.slice(0, 2));
    await delay(Math.max(0, snapshot.registration_end_at.getTime() - Date.now()) + 100);
    assert.deepEqual(await featuredIds(), [ids[1]]);
    assert.deepEqual((await pool.query("SELECT status,updated_at,registration_end_at FROM competition WHERE id=$1", [ids[0]])).rows[0], snapshot);
    const all = await (await apiRequest("/api/competitions?keyword=" + prefix)).json();
    assert.equal(all.total, ids.length);
  } finally { await pool.query("DELETE FROM competition WHERE id=ANY($1::uuid[])", [ids]); }
});

test("public cache cold/hot reads isolate identities and invalidate current published DTOs", async () => {
  const user=randomUUID(), competition=randomUUID(), award=randomUUID(), content=randomUUID();
  const title="cache-contract-fixture-"+competition, club=clubsData[0].id;
  await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,$2,$3)',[user,"缓存匿名人物",user+"@example.invalid"]);
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES($1::uuid,$1::text,$2,'合成','摘要','学院','upcoming')",[competition,title]);
  await pool.query("INSERT INTO award_certificate(id,user_id,competition_id,competition_title,image_url,status,show_on_homepage) VALUES($1,$2,$3,$4,'/images/static.png','approved',true)",[award,user,competition,title]);
  await pool.query("INSERT INTO hall_of_fame_entry(user_id,tag,status) VALUES($1,'缓存人物','active')",[user]);
  await pool.query("INSERT INTO club_content(id,club_slug,author_id,content_type,title,status) VALUES($1,$2,$3,'activity',$4,'published')",[content,club,user,title]);
  const routes=["/api/homepage","/api/competitions?keyword="+title,"/api/hall-of-fame","/api/awards","/api/clubs/"+club,"/api/clubs/"+club+"/contents","/api/clubs/"+club+"/contents/"+content];
  assert.equal((await apiRequest(routes[1])).status,200);
  const cacheDir=path.join(runtimeDirectory, ".next/standalone/build/api/.next/cache/fetch-cache");
  const coldEntries=[];
  // Next schedules the persistent cache write after returning the response.
  // Wait for actual bytes, retaining the requirement that a cold entry exists.
  const persistDeadline = Date.now() + 2000;
  while (!coldEntries.length && Date.now() < persistDeadline) {
    for (const file of await readdir(cacheDir)) {
      const fullPath=path.join(cacheDir,file);
      let cached;
      try { cached=JSON.parse(await readFile(fullPath,"utf8")); }
      catch (error) { if (error instanceof SyntaxError) continue; throw error; }
      if (cached.kind === "FETCH" && cached.data.body.includes(title)) coldEntries.push({fullPath,mtime:(await stat(fullPath)).mtimeMs});
    }
    if (!coldEntries.length) await delay(25);
  }
  assert.ok(coldEntries.length>0,"cold read must persist a Next public DTO cache entry");
  const views=Number((await pool.query("SELECT count(*) FROM event_log WHERE event_type='view_home'")).rows[0].count);
  for (const route of routes) {
    let expected: string | undefined;
    for (const cookie of [undefined,studentCookie,adminCookie]) {
      const response=await apiRequest(route,{headers:cookie?{cookie}:{}});
      assert.equal(response.status,200,route);
      assert.ok(response.headers.get("cache-control")?.includes("no-store"),route+": "+response.headers.get("cache-control"));
      assertSecurity(response,true);
      assert.equal(response.headers.get("set-cookie"),null,route);
      const body=await response.text(); if(expected===undefined) expected=body; else assert.equal(body,expected,route);
      assert.ok(!body.includes(user+"@example.invalid")); assert.ok(!body.includes('"capabilities"')); assert.ok(!body.includes('"reviewComment"'));
    }
  }
  assert.equal(Number((await pool.query("SELECT count(*) FROM event_log WHERE event_type='view_home'")).rows[0].count)-views,3);
  for (const entry of coldEntries) assert.equal((await stat(entry.fullPath)).mtimeMs,entry.mtime,"hot reads reuse the stored DTO without rerunning and rewriting the loader result");
  await pool.query("UPDATE competition SET status='archived' WHERE id=$1",[competition]);
  await pool.query("UPDATE award_certificate SET status='rejected' WHERE id=$1",[award]);
  await pool.query("UPDATE hall_of_fame_entry SET status='hidden' WHERE user_id=$1",[user]);
  await pool.query("UPDATE club_content SET status='offline' WHERE id=$1",[content]);
  const homepage=await (await apiRequest('/api/homepage')).json(); assert.ok(!homepage.featuredCompetitions.some((row:{id:string})=>row.id===competition)); assert.ok(!homepage.awardShowcaseEntries.some((row:{id:string})=>row.id===award)); assert.ok(!homepage.hallOfFameEntries.some((row:{userId:string})=>row.userId===user));
  assert.equal((await (await apiRequest(routes[1])).json()).total,0);
  assert.ok(!(await (await apiRequest('/api/awards')).json()).awards.some((row:{id:string})=>row.id===award));
  assert.equal((await apiRequest(routes[6])).status,404);
  assert.ok(!(await (await apiRequest(routes[5])).json()).data.some((row:{id:string})=>row.id===content));
  await pool.query('ALTER TABLE club_content RENAME TO unavailable_cache_fixture');
  try { const failed=await apiRequest(routes[5]); assert.equal(failed.status,503); assertSecurity(failed,true); }
  finally { await pool.query('ALTER TABLE unavailable_cache_fixture RENAME TO club_content'); }
});


test("award mutations reject oversized JSON and multipart without changing certificate or roster", async () => {
  const competition = randomUUID(), award = randomUUID();
  const owner = await piiOperator([]), administrator = await piiOperator([{ role: "super_admin" }]);
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES($1::uuid,$1::text,'JSON上界奖状','合成','摘要','学院','upcoming')", [competition]);
  await pool.query(`INSERT INTO award_certificate(id,user_id,competition_id,competition_title,status,image_url)
    VALUES($1,$2,$3,'JSON上界奖状','pending',$4)`, [award, owner.id, competition, `uploads/public/award/${competition}/bounded.png`]);
  try {
    for (const [path, method, cookie] of [
      [`/api/admin/award-certificates/${award}/review`, 'POST', administrator.cookie],
      [`/api/admin/award-certificates/${award}`, 'PATCH', administrator.cookie],
      [`/api/me/award-certificates/${award}/members`, 'POST', owner.cookie],
    ]) {
      const response = await apiRequest(path, { method, headers: { cookie, origin, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: JSON.stringify({ comment: 'x'.repeat(256 * 1024) }) });
      assert.equal(response.status, 413, path);
      assertSecurity(response, true);
    }
    assert.equal((await pool.query('SELECT status FROM award_certificate WHERE id=$1', [award])).rows[0].status, 'pending');
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM award_certificate_member WHERE award_certificate_id=$1', [award])).rows[0].n, 0);
    const before = Number((await pool.query('SELECT count(*) AS n FROM award_certificate WHERE user_id=$1', [owner.id])).rows[0].n);
    const oversizedForm = new FormData();
    oversizedForm.set('competitionId', competition);
    oversizedForm.set('file', new File([new Uint8Array(5 * 1024 * 1024 + 64 * 1024)], 'oversized.png', { type: 'image/png' }));
    const oversizedUpload = await apiRequest('/api/me/award-certificates', { method: 'POST', headers: { cookie: owner.cookie, origin, 'x-csrf-token': csrf }, body: oversizedForm });
    assert.equal(oversizedUpload.status, 413);
    assertSecurity(oversizedUpload, true);
    assert.equal(Number((await pool.query('SELECT count(*) AS n FROM award_certificate WHERE user_id=$1', [owner.id])).rows[0].n), before);
  } finally {
    await pool.query('DELETE FROM award_certificate WHERE id=$1', [award]);
    await pool.query('DELETE FROM competition WHERE id=$1', [competition]);
  }
});

test("award gallery excludes metadata when withdrawal commits between certificate and member reads", async () => {
  const competition = randomUUID(), award = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES($1::uuid,$1::text,'并发撤回HTTP','合成','摘要','学院','upcoming')", [competition]);
  await pool.query(`INSERT INTO award_certificate(id,user_id,competition_id,competition_title,status,image_url)
    VALUES($1,$2,$3,'并发撤回HTTP','approved',$4)`, [award, studentId, competition, `uploads/public/award/${competition}/withdrawal.png`]);
  await pool.query("INSERT INTO award_certificate_member(award_certificate_id,user_id,status) VALUES($1,$2,'verified')", [award, studentId]);
  const blocker = await pool.connect();
  let pending: Promise<Response> | undefined;
  try {
    await blocker.query('BEGIN');
    await blocker.query('LOCK TABLE award_certificate_member IN ACCESS EXCLUSIVE MODE');
    pending = apiRequest('/api/awards');
    let blocked = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const state = await pool.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND wait_event_type='Lock' AND query LIKE '%from "award_certificate_member"%'`);
      if (state.rowCount) { blocked = true; break; }
      await delay(20);
    }
    assert.ok(blocked, 'the HTTP request must have loaded approved certificates and be waiting for members');
    await pool.query("UPDATE award_certificate SET status='rejected',updated_at=now() WHERE id=$1", [award]);
    await blocker.query('COMMIT');
    const response = await pending;
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.ok(!data.awards.some((row: { id: string }) => row.id === award));
    assert.ok(!JSON.stringify(data).includes('并发撤回HTTP'));
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
    if (pending) await pending.catch(() => undefined);
    await pool.query('DELETE FROM award_certificate WHERE id=$1', [award]);
    await pool.query('DELETE FROM competition WHERE id=$1', [competition]);
  }
});

test("public asset byte reads reject stored objects above the upload budget and recover without changing eligibility", async () => {
  assert.ok(storageRoot);
  const competition = randomUUID(), id = randomUUID();
  const storageKey = `uploads/public/award/${competition}/bounded.png`;
  const parent = path.join(storageRoot, "public", "award", competition);
  const file = path.join(parent, "bounded.png");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  await mkdir(parent, { recursive: true }); await writeFile(file, png);
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES($1::uuid,$1::text,'字节上限合成比赛','合成','摘要','学院','upcoming')", [competition]);
  await pool.query("INSERT INTO award_certificate(id,user_id,competition_id,competition_title,status,image_url) VALUES($1,$2,$3,'字节上限合成比赛','approved',$4)", [id, studentId, competition, storageKey]);
  try {
    const detail = await apiRequest("/api/awards/" + id); assert.equal(detail.status, 200);
    const asset = (await detail.json()).award.imageUrl;
    await truncate(file, 20 * 1024 * 1024 + 1);
    const oversized = await apiRequest(asset);
    assert.equal(oversized.status, 503);
    assert.deepEqual(await oversized.json(), { code: "UNAVAILABLE" });
    assertSecurity(oversized, true);
    await writeFile(file, png);
    const recovered = await apiRequest(asset);
    assert.equal(recovered.status, 200);
    assert.deepEqual(Buffer.from(await recovered.arrayBuffer()), png);
    const tag = recovered.headers.get("etag"); assert.ok(tag);
    const conditional = () => request(asset, { headers: { "if-none-match": tag } });
    assert.equal((await conditional()).status, 304);
    await pool.query("ALTER TABLE award_certificate RENAME COLUMN updated_at TO unavailable_conditional_version");
    try { assert.equal((await conditional()).status, 503, "a cached representation cannot hide DB failure"); }
    finally { await pool.query("ALTER TABLE award_certificate RENAME COLUMN unavailable_conditional_version TO updated_at"); }
    assert.equal((await conditional()).status, 304);
    await pool.query("UPDATE award_certificate SET status='pending' WHERE id=$1", [id]);
    assert.equal((await apiRequest(asset)).status, 404);
    assert.equal((await conditional()).status, 404);
  } finally {
    await pool.query("DELETE FROM award_certificate WHERE id=$1", [id]);
    await pool.query("DELETE FROM competition WHERE id=$1", [competition]);
  }
});

test("award homepage and detail distinguish empty or missing data from database, member and asset failures", async () => {
  const competition = randomUUID(), id = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES($1::uuid,$1::text,'故障语义合成比赛','合成','摘要','学院','upcoming')", [competition]);
  await pool.query("INSERT INTO award_certificate(id,user_id,competition_id,competition_title,status,show_on_homepage,image_url) VALUES($1,$2,$3,'故障语义合成比赛','approved',true,$4)",
    [id, studentId, competition, `uploads/public/award/${competition}/error-fixture.png`]);
  const succeeds = async () => {
    const home = await apiRequest("/api/homepage");
    assert.equal(home.status, 200);
    assert.ok((await home.json()).awardShowcaseEntries.some((award: { id: string }) => award.id === id));
    const detail = await apiRequest("/api/awards/" + id);
    assert.equal(detail.status, 200);
    assert.equal((await detail.json()).award.id, id);
  };
  try {
    await succeeds();
    const faults = [
      ["ALTER TABLE award_certificate RENAME TO unavailable_award_http_fixture", "ALTER TABLE unavailable_award_http_fixture RENAME TO award_certificate", "data", "query"],
      ["ALTER TABLE award_certificate_member RENAME TO unavailable_member_http_fixture", "ALTER TABLE unavailable_member_http_fixture RENAME TO award_certificate_member", "data", "query"],
      ["ALTER TABLE award_certificate RENAME COLUMN updated_at TO unavailable_asset_version_fixture", "ALTER TABLE award_certificate RENAME COLUMN unavailable_asset_version_fixture TO updated_at", "assets", "assets"],
    ];
    for (const [breakSql, restoreSql, homePhase, detailPhase] of faults) {
      // Invalidate the successful homepage generation before injecting a failure;
      // recovery then exercises the very same failed generation, not a fresh key.
      await pool.query("UPDATE award_certificate SET updated_at=clock_timestamp() WHERE id=$1", [id]);
      await pool.query(breakSql);
      try {
        for (const [route, phase] of [["/api/homepage", homePhase], ["/api/awards/" + id, detailPhase]]) {
          const failed = await apiRequest(route);
          assert.equal(failed.status, 500, route);
          assertSecurity(failed, true);
          assert.deepEqual(await failed.json(), { message: "Internal server error." });
          assert.ok(failed.headers.get("server-timing")?.includes(phase + ";dur="));
          const requestId = failed.headers.get("x-request-id");
          assert.match(requestId ?? "", /^[a-f0-9-]{36}$/);
          assert.equal((await pool.query("SELECT request_id FROM api_error_log WHERE request_id=$1", [requestId])).rowCount, 1);
        }
      } finally { await pool.query(restoreSql); }
      await succeeds();
    }
    assert.equal((await apiRequest("/api/awards/" + randomUUID())).status, 404);
    await pool.query("UPDATE award_certificate SET status='pending' WHERE id=$1", [id]);
    assert.equal((await apiRequest("/api/awards/" + id)).status, 404);
    const home = await apiRequest("/api/homepage");
    assert.equal(home.status, 200);
    assert.ok(!(await home.json()).awardShowcaseEntries.some((award: { id: string }) => award.id === id));
  } finally {
    await pool.query("DELETE FROM award_certificate WHERE id=$1", [id]);
    await pool.query("DELETE FROM competition WHERE id=$1", [competition]);
  }
});

test("public read timing correlates real HTTP success, authentication denial and invalid assets", async () => {
  for (const [route, status] of [["/api/web/access", 204], ["/api/notices/published", 200], ["/api/awards", 200],
    ["/api/awards/years", 200], ["/api/awards/years/9997", 404],
    ["/api/homepage", 200], ["/api/me/session", 401], ["/api/portal/assets?key=invalid", 400]] as const) {
    const response = await apiRequest(route, { headers: { "x-request-id": "untrusted-secret" } });
    assert.equal(response.status, status, route);
    assertSecurity(response);
    const id = response.headers.get("x-request-id");
    assert.match(id ?? "", /^[a-f0-9-]{36}$/);
    assert.match(response.headers.get("server-timing") ?? "", /^api;dur=\d+\.\d(?:, (?:data|query|assets|eligibility|storage);dur=\d+\.\d)*$/);
    await response.arrayBuffer();
    for (let attempt = 0; !serverOutput.includes(`"requestId":"${id}"`) && attempt < 100; attempt++) await delay(10);
    assert.ok(serverOutput.includes(`"requestId":"${id}"`), "response ID must resolve to the safe timing log");
  }
});

test("Web public read timings resolve gate, SSR and BFF to real API response records", { skip: !webDirectory }, async (t) => {
  const records = () => serverOutput.split(/\r?\n/).filter(line => line.includes("[web:public-read] ")).flatMap(line => {
    try { return [JSON.parse(line.slice(line.indexOf("{"))) as { phase: string; apiRequestId: string | null; upstreamStatus: number; headersMs: number; totalMs: number; failed: boolean }]; }
    catch { return []; } // The rolling buffer can start in a partial line.
  });
  const previous = new Set(records().map(row => row.apiRequestId));
  const page = await request("/awards", { headers: { "x-request-id": "synthetic-caller-id" } });
  assert.equal(page.status, 200); await page.arrayBuffer();
  let pageRecords = records().filter(row => !previous.has(row.apiRequestId));
  for (let attempt = 0; attempt < 100 && !["gate", "ssr"].every(phase => pageRecords.some(row => row.phase === phase)); attempt++) {
    await delay(10); pageRecords = records().filter(row => !previous.has(row.apiRequestId));
  }
  t.diagnostic(JSON.stringify({ evidence: "paired-web-page-records", records: pageRecords }));
  for (const phase of ["gate", "ssr"]) {
    const record = pageRecords.find(row => row.phase === phase); assert.ok(record, phase);
    assert.match(record.apiRequestId ?? "", /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    assert.ok(serverOutput.includes(`"requestId":"${record.apiRequestId}"`), "Web ID must resolve to an actual API log");
    assert.equal(record.upstreamStatus, phase === "gate" ? 204 : 200); assert.equal(record.failed, false);
    assert.ok(Number.isFinite(record.totalMs) && record.totalMs >= record.headersMs);
  }
  const asset = await request("/api/portal/assets?key=invalid", { headers: { "x-request-id": "synthetic-caller-id" } });
  assert.equal(asset.status, 400); assertSecurity(asset); await asset.arrayBuffer();
  assert.match(asset.headers.get("server-timing") ?? "", /^api;dur=\d+(?:\.\d+)?(?:, (?:data|query|assets|eligibility|storage);dur=\d+(?:\.\d+)?)*, bff;dur=\d+(?:\.\d+)?$/);
  const id = asset.headers.get("x-request-id");
  for (let attempt = 0; attempt < 100 && !records().some(row => row.phase === "bff" && row.apiRequestId === id); attempt++) await delay(10);
  const bff = records().find(row => row.phase === "bff" && row.apiRequestId === id); assert.ok(bff);
  assert.equal(bff.upstreamStatus, 400); assert.equal(bff.failed, false);
  assert.ok(serverOutput.includes(`"requestId":"${id}"`));
  assert.doesNotMatch(JSON.stringify([...pageRecords, bff]), /synthetic-caller-id|Bearer|cookie|127\.0\.0\.1|\/api\//i);
  t.diagnostic(JSON.stringify({ evidence: "paired-web-public-read", pagePhases: pageRecords, asset: bff }));
});

test("awards bulk HTTP stays available under concurrent reads and reports database failures", async (t) => {
  const competition = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES($1::uuid,$1::text,'批量奖状HTTP','合成','摘要','学院','upcoming')", [competition]);
  try {
    await pool.query(`INSERT INTO award_certificate(user_id,competition_id,competition_title,status,image_url,image_thumb_url,image_large_url)
      SELECT $1::uuid,$2::text,'批量奖状HTTP','approved',
        'uploads/public/award/'||$2||'/'||n||'-original.png',
        'uploads/public/award/'||$2||'/'||n||'-thumb.png',
        'uploads/public/award/'||$2||'/'||n||'-large.png' FROM generate_series(1,1000) n`, [studentId, competition]);
    collectedPoolTimings = [];
    const durations: number[] = [];
    const started = performance.now();
    for (let wave = 0; wave < 5; wave++) await Promise.all(Array.from({ length: 12 }, async () => {
      const requestStarted = performance.now();
      const response = await apiRequest("/api/awards");
      assert.equal(response.status, 200);
      assertSecurity(response, true);
      const body = await response.json();
      const own = body.awards.filter((row: { competitionId: string }) => row.competitionId === competition);
      assert.equal(own.length, 1000);
      assert.ok(own.every((row: { imageUrl: string; imageLargeUrl: string }) => row.imageUrl.startsWith('/api/portal/assets?') && row.imageLargeUrl.startsWith('/api/portal/assets?')));
      durations.push(performance.now() - requestStarted); // Includes the complete JSON body.
    }));
    for (let attempt = 0; collectedPoolTimings.length < 60 && attempt < 100; attempt++) await delay(10);
    assert.equal(collectedPoolTimings.length, 60);
    const metrics = collectedPoolTimings.map(line => JSON.parse(line.slice(line.indexOf('{'))));
    const sorted = [...durations].sort((a, b) => a - b);
    const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1];
    t.diagnostic(JSON.stringify({ evidence: "awards-concurrent-http", certificates: 1000, waves: 5, concurrentRequests: 12, requests: durations.length, errors: 0,
      durationMs: performance.now() - started, p50Ms: percentile(0.5), p95Ms: percentile(0.95), p99Ms: percentile(0.99),
      poolMax: process.env.PG_POOL_MAX ?? "5", processPeakActive: metrics.at(-1).pool.peak.active, processPeakWaiting: metrics.at(-1).pool.peak.waiting,
      acquisitionErrors: metrics.at(-1).pool.acquisition.errors,
    }));
    const timing = serverOutput.split(/\r?\n/).filter(line => line.includes('[api:awards:public:timing]')).at(-1);
    assert.ok(timing);
    const metric = JSON.parse(timing.slice(timing.indexOf('{')));
    assert.equal(metric.status, 200);
    assert.equal(metric.pool.max, Number(process.env.PG_POOL_MAX ?? 5));
    assert.ok(metric.durationMs >= 0);
    assert.equal(metric.pool.acquisition.errors, 0);
    await pool.query('ALTER TABLE award_certificate RENAME TO unavailable_gallery_fixture');
    try {
      const failed = await apiRequest('/api/awards');
      assert.equal(failed.status, 500);
      assertSecurity(failed, true);
      assert.deepEqual(await failed.json(), { message: 'Internal server error.' });
      const id = failed.headers.get("x-request-id");
      assert.match(id ?? "", /^[a-f0-9-]{36}$/);
      assert.match(failed.headers.get("server-timing") ?? "", /query;dur=/);
      const errors = await pool.query("SELECT request_id FROM api_error_log WHERE request_id=$1", [id]);
      assert.equal(errors.rowCount, 1, "response and persisted API error must share the generated ID");
    } finally { await pool.query('ALTER TABLE unavailable_gallery_fixture RENAME TO award_certificate'); }
    assert.equal((await apiRequest('/api/awards')).status, 200);
  } finally {
    collectedPoolTimings = undefined;
    await pool.query('DELETE FROM award_certificate WHERE competition_id=$1', [competition]);
    await pool.query('DELETE FROM competition WHERE id=$1', [competition]);
  }
});

test("layered awards HTTP reconciles years, filters, bounded pages and revocation through the paired Web", async (t) => {
  const competitions = [randomUUID(), randomUUID(), randomUUID()];
  const [x, y, bulk] = competitions;
  const title = "合成同名赛事" + "长中文名称".repeat(12);
  for (const id of competitions) {
    await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status,competition_year) VALUES($1::uuid,$1::text,$2,'合成','摘要','学院','upcoming',$3)", [id, title, id === bulk ? 2048 : 2030]);
    await mkdir(path.join(storageRoot!, "public", "award", id), { recursive: true });
    await writeFile(path.join(storageRoot!, "public", "award", id, "certificate.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=", "base64"));
  }
  const web = webDirectory ? await import(pathToFileURL(path.join(webDirectory, "src/lib/award-gallery.ts")).href) : null;
  const read = async (route: string, schema?: { parse: (value: unknown) => unknown }) => {
    const response = await apiRequest(route);
    assert.equal(response.status, 200, route);
    assertSecurity(response, true);
    const data = await response.json();
    if (schema) schema.parse(data);
    assert.doesNotMatch(JSON.stringify(data), /studentNo|reviewComment|@example\.invalid/);
    return data;
  };
  try {
    await pool.query(`INSERT INTO award_certificate(user_id,competition_id,competition_title,status,award_year,award_level,image_url)
      SELECT $1,$2,'历史证书标题','approved',CASE WHEN n<=2 THEN 2029 WHEN n=3 THEN NULL ELSE 2030 END,
        CASE WHEN n IN (2,5) THEN E' \\t ' ELSE '一等奖' END,$3 FROM generate_series(1,5) n`, [studentId, x, `uploads/public/award/${x}/certificate.png`]);
    await pool.query(`INSERT INTO award_certificate(user_id,competition_id,competition_title,status,award_year,award_level,image_url)
      SELECT $1,$2,'历史证书标题','approved',2030,CASE WHEN n=25 THEN '二等奖' ELSE '一等奖' END,$3 FROM generate_series(1,25) n`, [studentId, y, `uploads/public/award/${y}/certificate.png`]);
    await pool.query(`INSERT INTO award_certificate(user_id,competition_id,competition_title,status,award_year,image_url)
      VALUES($1,$2,'私有待审标记','pending',2030,$3),($1,$2,'私有驳回标记','rejected',2030,$3)`, [studentId, y, `uploads/public/award/${y}/certificate.png`]);
    for (const invalidOrMissingId of ["not-a-uuid", "0000", randomUUID()]) {
      const missing = await apiRequest("/api/awards/" + invalidOrMissingId);
      assert.equal(missing.status, 404); assertSecurity(missing, true);
    }
    const search = "/api/awards?search=1&year=2030&competitionId=" + y;
    const matches = await read(search + "&q=历史证书标题&page=2");
    assert.equal(matches.total, 25);
    assert.equal(matches.items.length, 5);
    assert.equal(matches.items[0].item.competitionId, y);
    assert.equal((await read(search + "&q=私有")).total, 0);
    assert.equal((await read(search + "&q=历史&levels=二等奖")).total, 1);
    assert.equal((await read(search + "&q=历史&mode=exact")).total, 0);
    for (const suffix of ["&q=a&q=b", "&mode=regex", "&year=2031", "&userId=x", "&levels=a&excludeLevels=b", "&pageSize=51"]) {
      assert.equal((await apiRequest(search + suffix)).status, 400);
    }
    assert.equal((await apiRequest("/api/hall-of-fame?search=1&mode=regex")).status, 400);
    if (webDirectory) {
      const result = await request(`/awards/year/2030/${y}?q=历史&levels=二等奖`);
      assert.equal(result.status, 200);
      const html = await result.text();
      assert.match(html, /历史证书标题/);
      assert.doesNotMatch(html, /私有待审标记|私有驳回标记/);
      const mine = await request("/me/achievements", { headers: { cookie: studentCookie } });
      assert.equal(mine.status, 200);
      const personal = await mine.text();
      assert.match(personal, /私有待审标记/);
      assert.match(personal, /比赛年份/);
      assert.match(personal, /查看证书与审核详情/);
    }
    const overview = await read("/api/awards/years", web?.awardYearSummariesSchema);
    const ownYears = overview.years.filter((row: { year: number }) => [2029, 2030].includes(row.year));
    assert.equal(ownYears.length, 2);
    assert.equal(ownYears.find((row: { year: number }) => row.year === 2029).certificateCount, 2);
    const currentYear = ownYears.find((row: { year: number }) => row.year === 2030);
    assert.equal(currentYear.competitionCount, 2); assert.equal(currentYear.certificateCount, 28);
    assert.deepEqual(new Set(currentYear.competitions.map((row: { competitionId: string }) => row.competitionId)), new Set([x, y]));
    const year = await read("/api/awards/years/2030", web?.awardYearCompetitionsSchema);
    assert.equal(year.certificateCount, 28); assert.equal(year.competitionCount, 2);
    assert.ok(year.competitions.every((row: { levels: Array<{ certificateCount: number }>; certificateCount: number }) => row.levels.reduce((sum, item) => sum + item.certificateCount, 0) === row.certificateCount));
    assert.doesNotMatch(JSON.stringify([overview, year]), /imageUrl|awards|私有待审标记|私有驳回标记/);
    const base = `/api/awards/years/2030/${y}`;
    const first = await read(base + "?page=1", web?.awardCompetitionCertificatesSchema);
    const second = await read(base + "?page=2", web?.awardCompetitionCertificatesSchema);
    assert.equal(first.certificateCount, 25); assert.equal(first.awards.length, 24);
    assert.equal(second.awards.length, 1); assert.equal(second.page.pageCount, 2);
    assert.equal(new Set([...first.awards, ...second.awards].map(row => row.id)).size, 25);
    const cursorPage = await read(base + "?cursor=" + first.page.nextCursor, web?.awardCompetitionCertificatesSchema);
    assert.deepEqual(cursorPage.awards.map((row: { id: string }) => row.id), second.awards.map((row: { id: string }) => row.id));
    const selected = await read(base + "?page=1&levels=" + encodeURIComponent("一等奖"), web?.awardCompetitionCertificatesSchema);
    const excluded = await read(base + "?page=1&excludeLevels=" + encodeURIComponent("一等奖"), web?.awardCompetitionCertificatesSchema);
    assert.equal(selected.awards.length, 24); assert.equal(selected.page.pageCount, 1);
    assert.equal(excluded.awards.length, 1); assert.equal(excluded.awards[0].level, "二等奖");
    assert.deepEqual(selected.levels, first.levels); assert.deepEqual(excluded.levels, first.levels);
    const zero = await read(base + "?page=1&levels=" + encodeURIComponent("不存在等级"), web?.awardCompetitionCertificatesSchema);
    assert.equal(zero.awards.length, 0); assert.equal(zero.certificateCount, 25);
    assert.equal((await read(`/api/awards/years/2030/${x}?page=1`)).certificateCount, 3);
    assert.equal((await read(`/api/awards/years/2029/${x}?page=1`)).certificateCount, 2);
    for (const suffix of ["?page=0", "?page=10001", "?page=1&page=2", "?page=1&cursor=x", "?limit=25", "?cursor=broken", "?unknown=1", "?levels=", "?levels=a&excludeLevels=b"]) {
      const response = await apiRequest(base + suffix);
      assert.equal(response.status, 400, suffix); assert.equal((await response.json()).code, "INVALID_AWARD_PAGE");
    }
    assert.equal((await apiRequest(base + "?page=3")).status, 404);
    assert.equal((await apiRequest(`/api/awards/years/2029/${y}`)).status, 404);
    assert.equal((await apiRequest(`/api/awards/years/2030/${x}?cursor=${first.page.nextCursor}`)).status, 400);
    const imageUrl = first.awards[0].imageUrl;
    assert.match(imageUrl, /^\/api\/portal\/assets\?/);
    const image = await request(imageUrl);
    assert.equal(image.status, 200); assert.equal(image.headers.get("content-type"), "image/png");
    assert.ok((await image.arrayBuffer()).byteLength > 0);
    if (webDirectory) {
      for (const cookie of ["", studentCookie]) {
        for (const route of ["/awards", "/awards/year/2030"]) {
          const response = await request(route, { headers: cookie ? { cookie } : {} });
          assert.equal(response.status, 200);
          const html = await response.text();
          // A streamed loading fallback may have its own <main> before the resolved gallery.
          const mains = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").match(/<main\b[^>]*>[\s\S]*?<\/main>/gi) ?? [];
          assert.ok(mains.some(main => main.includes(title)), route);
          for (const main of mains) assert.doesNotMatch(main, /<img\b/);
        }
      }
      for (const route of ["/api/awards/years", "/api/awards/years/2030", base]) assert.equal((await request(route)).status, 404, "SSR access must not grant browser JSON capabilities");
      assert.equal((await fetch(previewOrigin + imageUrl)).status, 200);
    }
    const sizes = [0, 10, 50, 200, 1000];
    for (const size of sizes) {
      await pool.query("DELETE FROM award_certificate WHERE competition_id=$1", [bulk]);
      await pool.query(`INSERT INTO award_certificate(user_id,competition_id,competition_title,status,award_level,image_url)
        SELECT $1,$2,'批量分层证书','approved','一等奖',$3 FROM generate_series(1,$4::integer)`, [studentId, bulk, `uploads/public/award/${bulk}/certificate.png`, size]);
      const summary = await read("/api/awards/years", web?.awardYearSummariesSchema);
      assert.equal(summary.years.find((row: { year: number }) => row.year === 2048)?.certificateCount ?? 0, size);
      const bulkRoute = `/api/awards/years/2048/${bulk}`;
      if (!size) {
        assert.equal((await apiRequest("/api/awards/years/2048")).status, 404);
        assert.equal((await apiRequest(bulkRoute)).status, 404);
      } else {
        const data = await read(bulkRoute + "?page=1", web?.awardCompetitionCertificatesSchema);
        assert.equal(data.certificateCount, size); assert.equal(data.awards.length, Math.min(size, 24));
        const last = await read(bulkRoute + "?page=" + Math.ceil(size / 24), web?.awardCompetitionCertificatesSchema);
        assert.equal(last.awards.length, size % 24 || 24);
      }
    }
    await pool.query("UPDATE award_certificate SET status='rejected',updated_at=now() WHERE competition_id=$1", [y]);
    assert.equal((await read(search + "&q=历史")).total, 0);
    assert.equal((await apiRequest(base)).status, 404); assert.equal((await request(imageUrl)).status, 404);
    assert.equal((await read("/api/awards/years/2030")).certificateCount, 3);
    await pool.query('ALTER TABLE award_certificate RENAME TO unavailable_layered_awards');
    try {
      for (const route of ["/api/awards/years", "/api/awards/years/2030", `/api/awards/years/2030/${x}`, "/api/awards/" + first.awards[0].id]) {
        const response = await apiRequest(route); assert.equal(response.status, 500);
        assert.deepEqual(await response.json(), { message: "Internal server error." });
      }
    } finally { await pool.query('ALTER TABLE unavailable_layered_awards RENAME TO award_certificate'); }
    t.diagnostic(JSON.stringify({ evidence: "layered-awards-http", sizes, pairedWeb: Boolean(webDirectory), storage: "local synthetic PNG, not OSS", frozenFixture: { years: 2, distinctCompetitions: 2, certificates: 30 } }));
  } finally {
    await pool.query("DELETE FROM award_certificate WHERE competition_id=ANY($1::text[])", [competitions]);
    await pool.query("DELETE FROM competition WHERE id=ANY($1::uuid[])", [competitions]);
  }
});


async function registrationPIIFixture() {
  const owner = randomUUID();
  const a = randomUUID(), b = randomUUID();
  const marker = "PII-" + randomUUID();
  await pool.query('INSERT INTO "user"(id,name,email,student_no,phone) VALUES ($1,$2,$3,$4,$5)', [owner, "=" + marker, `${owner}@example.invalid`, "@synthetic-student", "+13800000000"]);
  for (const competition of [a,b]) {
    await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES ($1,$2,'合成PII比赛','数学','测试','学院','registration_open')", [competition,competition]);
    const form = (await pool.query("INSERT INTO registration_form(competition_id) VALUES ($1) RETURNING id", [competition])).rows[0].id;
    const version = (await pool.query("INSERT INTO registration_form_version(form_id,version_no) VALUES ($1,1) RETURNING id", [form])).rows[0].id;
    const number = "PII" + competition.replaceAll("-", "").slice(0,20);
    const key = `uploads/private/registration/${competition}/pii.pdf`;
    const payload = { teamName: "=" + marker, attachments:[{storageKey:key}] };
    const registration = (await pool.query("INSERT INTO registration(registration_no,competition_id,form_version_id,applicant_user_id,apply_mode,status,payload_json,applicant_snapshot_json,submitted_at) VALUES ($1,$2,$3,$4,'team','submitted',$5,$6,now()) RETURNING id", [number,competition,version,owner,payload,{name:"=" + marker,studentNo:"@synthetic-student",phone:"+13800000000",email:`${owner}@example.invalid`}])).rows[0].id;
    for (const [role,name] of [["member","+Member-"+marker],["advisor","-Advisor-"+marker]]) {
      await pool.query("INSERT INTO registration_team_member(registration_id,is_leader,member_role,name,student_no,phone,email,sort_order) VALUES ($1,false,$2,$3,'@synthetic-member','+13800000001','synthetic@example.invalid',1)", [registration,role,name]);
    }
    await mkdir(path.join(storageRoot!,"private","registration",competition),{recursive:true});
    await writeFile(path.join(storageRoot!,"private","registration",competition,"pii.pdf"), "%PDF-1.4\n" + marker);
  }
  return { a,b,marker,owner, number:(competition:string)=>"PII"+competition.replaceAll("-", "").slice(0,20), key:(competition:string)=>`uploads/private/registration/${competition}/pii.pdf` };
}

async function piiOperator(grants: Array<{role:string; competitionId?:string; expiresAt?:Date; revokedAt?:Date}>) {
  const id=randomUUID();
  await pool.query('INSERT INTO "user"(id,name,email) VALUES ($1,\'合成PII操作者\',$2)',[id,`${id}@example.invalid`]);
  const grantIds:string[]=[];
  for(const grant of grants) {
    const result=await pool.query("INSERT INTO role_assignment(user_id,role,scope_type,competition_id,expires_at,revoked_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",[id,grant.role,grant.competitionId?"competition":"global",grant.competitionId??null,grant.expiresAt??null,grant.revokedAt??null]);
    grantIds.push(result.rows[0].id);
  }
  // Forged stale role claims in a correctly signed cookie still cannot authorize PII.
  const cookie=`${cookieName}=${await encode({token:{uid:id,role:"super_admin",roles:["super_admin"]},secret,salt:cookieName})}; competition_csrf_token=${csrf}`;
  return {id,cookie,grantIds};
}

test("public regex HTTP: disabled gate or bounded grammar, source semantics, budgets, safe errors and rate recovery", async () => {
  const regexRequest=(route: string)=>apiRequest(route,{headers:{"x-forwarded-for":"127.0.0.2"}});
  const base = "/api/competitions?search=1&year=9997&mode=regex&q=";
  if (!testRegexEnabled) {
    const response=await regexRequest(base+"a"); assert.equal(response.status,400); assert.equal((await response.json()).code,"UNSUPPORTED_SEARCH_MODE"); return;
  }
  const id=randomUUID();
  const row={title:"数学 😀",category:"a.b",department:"C++"};
  await pool.query("INSERT INTO competition(id,slug,title,category,department,summary,status,competition_year,search_text) VALUES($1,$2,$3,$4,$5,'synthetic','registration_open',9997,$6)",[id,id,row.title,row.category,row.department,makeSearchProjection(row)]);
  const result=await regexRequest(base+encodeURIComponent("^数学 .{1}$"));
  assert.equal(result.status,200,await result.clone().text()); const payload=await result.json(); assert.equal(payload.total,1); assert.equal(payload.items[0].score,1000); assert.deepEqual(payload.items[0].matchedFields,["title"]);
  const spaces=await regexRequest(base+encodeURIComponent(" ")); assert.equal((await spaces.json()).total,1);
  assert.equal((await (await regexRequest(base+"c")).json()).total,0); // Case sensitive raw C++.
  for (const pattern of ["[","a{99}","(a+)+$","a".repeat(129)]) {
    const response=await regexRequest(base+encodeURIComponent(pattern)); assert.equal(response.status,400); const error=await response.text(); assert.ok(!error.includes("SELECT") && !error.includes(pattern));
  }
  const over=randomUUID();
  const question={title:"budget",body:"x".repeat(16385)};
  await pool.query("INSERT INTO question(id,competition_id,author_id,title,body,search_text) VALUES($1,$2,$3,$4,$5,$6)",[over,id,studentId,question.title,question.body,makeSearchProjection(question)]);
  const capacity=await regexRequest(`/api/questions?search=1&competitionId=${id}&mode=regex&q=x`); assert.equal(capacity.status,503); assert.equal((await capacity.json()).code,"REGEX_CAPACITY_EXCEEDED");
  await pool.query("DELETE FROM question WHERE id=$1",[over]);
  const denied=await regexRequest(base+"a&flags=i"); assert.equal(denied.status,400);
  let throttled=false;
  for (let i=0;i<22;i++) { const response=await regexRequest(base+"a"); if (response.status===429) {throttled=true;assert.ok(response.headers.get("retry-after"));break;} }
  assert.ok(throttled);
  const ordinary=await regexRequest("/api/competitions?search=1&year=9997&q="+encodeURIComponent("数学")); assert.equal(ordinary.status,200); assert.equal((await ordinary.json()).total,1);
});

test("admin search HTTP: strict aliases, scoped exact filters, current roles, masks and parallel routes", async () => {
  const f = await registrationPIIFixture();
  const a = randomUUID(), b = randomUUID();
  for (const [id,competitionId] of [[a,f.a],[b,f.b]]) await pool.query("INSERT INTO question(id,competition_id,author_id,title,body,search_text) VALUES($1,$2,$3,'http%_!literal','合成正文',$4)", [id,competitionId,f.owner,makeSearchProjection({title:"http%_!literal",body:"合成正文"})]);
  const scoped = await piiOperator([{role:"competition_admin",competitionId:f.a},{role:"analytics_viewer"}]);
  const call = (suffix: string, cookie=scoped.cookie) => apiRequest("/api/admin/search?target=questions"+suffix,{headers:{cookie}});
  assert.equal((await (await call("&q="+a)).json()).pagination.total,1);
  assert.equal((await (await call("&q="+b)).json()).pagination.total,0);
  assert.equal((await (await call("&q="+a+"&status=closed")).json()).pagination.total,0);
  assert.equal((await (await call("&competition_id="+f.b)).json()).pagination.total,0);
  assert.deepEqual((await (await call("&keyword=http%25_%21literal")).json()).data,(await (await call("&q=http%25_%21literal")).json()).data);
  for (const suffix of ["&q=x&keyword=y","&page=-1","&page=1.1","&page=Infinity","&pageSize=201","&pageSize=0","&page=1&page=2","&mode=regex","&fields=email","&status=bad"]) {
    const response = await call(suffix); assert.equal(response.status,400,suffix); assertSecurity(response,true);
  }
  assert.equal((await call("&pageSize=200")).status,200);
  await pool.query("UPDATE role_assignment SET revoked_at=now() WHERE id=$1",[scoped.grantIds[0]]);
  assert.equal((await call("&q="+a)).status,403);
  assert.equal((await call("",studentCookie)).status,403);
  const security = await piiOperator([{role:"security_admin"}]);
  const email=`${f.owner}@example.invalid`;
  const users=await apiRequest("/api/admin/search?target=users&q="+encodeURIComponent(email),{headers:{cookie:security.cookie}});
  assert.equal(users.status,200); const payload=await users.json(); assert.equal(payload.keywordType,"email_exact"); assert.equal(payload.pagination.total,1);
  assert.ok(String(payload.data[0].email).includes("*")); assert.ok(!JSON.stringify(payload).includes("password_hash"));
  const specialized=await request("/api/admin/users?q="+encodeURIComponent(email),{headers:{cookie:security.cookie}});
  assert.equal(specialized.status,200); assert.equal((await specialized.json()).users.length,1);
  for (const route of ["/api/admin/users?q=x&keyword=y","/api/admin/users?mode=regex","/api/admin/users?page=0"]) assert.equal((await request(route,{headers:{cookie:security.cookie}})).status,400);
  const secondPage = await request("/api/admin/users?page=2&pageSize=1",{headers:{cookie:security.cookie}});
  assert.equal(secondPage.status, 200);
  const userPage = await secondPage.json();
  assert.equal(userPage.page, 2); assert.equal(userPage.pageSize, 1); assert.ok(userPage.users.length <= 1);
  const exporter=await piiOperator([{role:"super_admin"}]);
  await pool.query('UPDATE "user" SET name=\'HTTP%_!PII\' WHERE id=$1',[f.owner]);
  const headers={cookie:exporter.cookie};
  const filter="competitionId="+f.a+"&q="+encodeURIComponent("%_!");
  const listing=await request("/api/admin/applications?"+filter,{headers}); assert.equal(listing.status,200); assert.equal((await listing.json()).applications.length,1);
  const csv=await request("/api/admin/applications/export?"+filter,{headers}); assert.equal(csv.status,200); assert.ok((await csv.text()).includes(f.marker));
  const noMatch=await request("/api/admin/applications?competitionId="+f.a+"&q="+encodeURIComponent("%_!none"),{headers}); assert.deepEqual((await noMatch.json()).applications,[]);
  for (const route of ["/api/admin/applications?keyword=x&q=y","/api/admin/applications/export?"+filter+"&competitionId="+f.b,"/api/admin/security/events?path=%25_!&page=1.5","/api/admin/security/situation/events?page_size=200&page_size=1"]) assert.equal((await request(route,{headers})).status,400,route);
});

test("registration PII HTTP matrix constrains list, detail, CSV, XLSX and referenced attachments", async () => {
  const f=await registrationPIIFixture();
  const cases:Array<[Array<{role:string;competitionId?:string;expiresAt?:Date;revokedAt?:Date}>, boolean,boolean]> = [
    [[{role:"super_admin"}],true,true], [[{role:"business_admin"}],true,true],
    [[{role:"competition_admin",competitionId:f.a}],true,false],
    ...["analytics_viewer","security_admin","supervisor","student_user","content_editor","temporary_admin"].map(role=>[[{role}],false,false] as [Array<{role:string}>,boolean,boolean]),
    [[{role:"analytics_viewer"},{role:"competition_admin",competitionId:f.a}],true,false],
    [[{role:"security_admin"},{role:"competition_admin",competitionId:f.a}],true,false],
    [[{role:"business_admin"},{role:"analytics_viewer"}],true,true],
    [[{role:"business_admin",competitionId:f.a},{role:"analytics_viewer"}],true,false],
    [[{role:"super_admin",expiresAt:new Date(Date.now()-1000)}],false,false],
    [[{role:"super_admin",revokedAt:new Date()}],false,false], [[],false,false],
  ];
  for(const [grants,allowA,allowB] of cases) {
    const actor=await piiOperator(grants);
    const label=JSON.stringify(grants);
    if(grants.some(grant=>grant.role==="content_editor")) {
      await pool.query(await readFile(new URL("../../src/lib/db/migrations/0014_expand_admin_roles.sql",import.meta.url),"utf8"));
      assert.equal((await pool.query("SELECT role FROM role_assignment WHERE user_id=$1",[actor.id])).rows[0].role,"content_editor");
    }
    for(const [competition,allowed] of [[f.a,allowA],[f.b,allowB]] as const) {
      for(const route of [`/api/admin/applications?competitionId=${competition}`,`/api/admin/applications/${f.number(competition)}`,
        `/api/admin/applications/export?competitionId=${competition}&format=csv`, `/api/admin/applications/export?competitionId=${competition}&format=xlsx`, `/api/uploads?key=${encodeURIComponent(f.key(competition))}`]) {
        const response=await apiRequest(route,{headers:{cookie:actor.cookie}});
        assert.equal(response.status,allowed?200:403,label+" "+route); assertSecurity(response,true);
        if(!allowed) assert.ok(!(await response.text()).includes(f.marker));
        else if(route.includes("format=xlsx")) {
          const XLSX=await import("xlsx"); const book=XLSX.read(Buffer.from(await response.arrayBuffer()),{type:"buffer"});
          const rows=XLSX.utils.sheet_to_json<Record<string,string>>(book.Sheets[book.SheetNames[0]]);
          assert.equal(rows.length,1); assert.ok(rows[0]["申请人"].includes(f.marker));
          for(const key of ["申请人","队员1姓名","指导教师姓名","学号","手机号"]) assert.ok(rows[0][key].startsWith("'"),key);
          for(const cell of Object.values(book.Sheets[book.SheetNames[0]])) if(cell && typeof cell==="object") assert.equal(cell.f,undefined);
        } else if(route.includes("format=csv")) {
          const csv=await response.text(); assert.ok(csv.includes(f.marker)); assert.ok(csv.includes("'@synthetic-student")); assert.ok(csv.includes("'+Member-")); assert.ok(csv.includes("'-Advisor-"));
          const audit=(await pool.query("SELECT metadata_json FROM event_log WHERE metadata_json->>'requestId'=$1",[response.headers.get("x-request-id")])).rows;
          assert.equal(audit.length,1); assert.equal(audit[0].metadata_json.rowCount,1); assert.ok(actor.grantIds.includes(audit[0].metadata_json.grantId));
          assert.ok(!JSON.stringify(audit).includes(f.marker));
        }
      }
      if(!allowed) {
        const headers={cookie:actor.cookie,origin,"x-csrf-token":csrf,"content-type":"application/json"};
        for(const [route,body] of [[`/api/admin/applications/${f.number(competition)}/review`,{action:"approve",comment:"合成审核"}],
          ["/api/admin/applications",{ids:[f.number(competition)],competitionId:competition,action:"approve",comment:"合成批量审核"}]] as const) {
          const response=await apiRequest(route,{method:"POST",headers,body:JSON.stringify(body)});
          assert.equal(response.status,403,label+" "+route);assertSecurity(response,true);assert.ok(!(await response.text()).includes(f.marker));
        }
      }
    }
    const list=await apiRequest("/api/admin/applications",{headers:{cookie:actor.cookie}});
    assert.equal(list.status,allowA?200:403,label+" unfiltered list"); assertSecurity(list,true);
    if(allowA && !allowB) assert.ok((await list.json()).applications.every((row:{competitionId:string})=>row.competitionId===f.a));
    if(grants.some(grant=>grant.role==="analytics_viewer")) {
      const analytics=await apiRequest("/api/admin/analytics",{headers:{cookie:actor.cookie}}); assert.equal(analytics.status,200);
      const payload=await analytics.json(); assert.ok(payload.overview); assert.ok(payload.users.byCollege);
      if(!allowA) {assert.deepEqual(payload.users.highIntentUsers,[]); assert.ok(!JSON.stringify(payload).includes(f.marker));}
    }
  }
  const ownerCookie=`${cookieName}=${await encode({token:{uid:f.owner},secret,salt:cookieName})}`;
  assert.equal((await apiRequest(`/api/uploads?key=${encodeURIComponent(f.key(f.a))}`,{headers:{cookie:ownerCookie}})).status,200);
  if(webDirectory) {
    const denied=await piiOperator([{role:"supervisor"}]);
    const page=await request("/admin/applications",{headers:{cookie:denied.cookie}});
    assert.ok(!(await page.text()).includes(f.marker));
    const gateway=await request(`/api/admin/applications/export?competitionId=${f.a}`,{headers:{cookie:denied.cookie}});
    assert.equal(gateway.status,403); assertSecurity(gateway,true); assert.ok(!(await gateway.text()).includes(f.marker));
  }
});

test("PII revocation, expiry, disabled accounts and authorization/audit outages fail closed on the next request", async () => {
  const f=await registrationPIIFixture();
  const actor=await piiOperator([{role:"competition_admin",competitionId:f.a}]);
  const routes=[`/api/admin/applications?competitionId=${f.a}`,`/api/admin/applications/${f.number(f.a)}`,`/api/admin/applications/export?competitionId=${f.a}`,`/api/uploads?key=${encodeURIComponent(f.key(f.a))}`];
  const verify=async(status:number)=>{for(const route of routes){const response=await apiRequest(route,{headers:{cookie:actor.cookie}});assert.equal(response.status,status,route);assertSecurity(response,true);if(status!==200)assert.ok(!(await response.text()).includes(f.marker));}};
  await verify(200);
  await pool.query("UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1",[actor.id]); await verify(403);
  await pool.query("UPDATE role_assignment SET revoked_at=null,expires_at=now()-interval '1 second' WHERE user_id=$1",[actor.id]); await verify(403);
  await pool.query("UPDATE role_assignment SET expires_at=null WHERE user_id=$1",[actor.id]);
  await pool.query('UPDATE "user" SET status=\'disabled\' WHERE id=$1',[actor.id]); await verify(401);
  await pool.query('UPDATE "user" SET status=\'active\' WHERE id=$1',[actor.id]);
  await pool.query('ALTER TABLE role_assignment RENAME TO unavailable_pii_grants');
  try { await verify(503); } finally {await pool.query('ALTER TABLE unavailable_pii_grants RENAME TO role_assignment');}
  await pool.query("CREATE FUNCTION fail_pii_export_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='admin.applications.exported' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$");
  await pool.query("CREATE TRIGGER pii_export_audit_failure BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION fail_pii_export_audit()");
  try {
    const response=await apiRequest(routes[2],{headers:{cookie:actor.cookie}});assert.equal(response.status,503);assertSecurity(response,true);assert.ok(!(await response.text()).includes(f.marker));
  } finally {await pool.query("DROP TRIGGER pii_export_audit_failure ON event_log");await pool.query("DROP FUNCTION fail_pii_export_audit()");}
});

test("export parameters, empty results and rate-limit responses retain no-store and a persisted outcome", async () => {
  const f=await registrationPIIFixture();const actor=await piiOperator([{role:"super_admin"}]);
  for(const query of ["",`?competitionId=${f.a}&format=exe`,`?competitionId=invalid`]) {
    const response=await apiRequest("/api/admin/applications/export"+query,{headers:{cookie:actor.cookie}});assert.equal(response.status,400);assertSecurity(response,true);
  }
  const unauthorized=await apiRequest(`/api/admin/applications/export?competitionId=${f.a}`);assert.equal(unauthorized.status,401);assertSecurity(unauthorized,true);
  const empty=await apiRequest(`/api/admin/applications/export?competitionId=${randomUUID()}`,{headers:{cookie:actor.cookie}});assert.equal(empty.status,200);assertSecurity(empty,true);assert.ok(!(await empty.text()).includes(f.marker));
  for(let attempt=4;attempt<10;attempt++) assert.equal((await apiRequest(`/api/admin/applications/export?competitionId=${f.a}`,{headers:{cookie:actor.cookie}})).status,200);
  const limited=await apiRequest(`/api/admin/applications/export?competitionId=${f.a}`,{headers:{cookie:actor.cookie}});assert.equal(limited.status,429);assertSecurity(limited,true);assert.ok(limited.headers.get("retry-after"));
  const audit=(await pool.query("SELECT metadata_json FROM event_log WHERE metadata_json->>'requestId'=$1",[limited.headers.get("x-request-id")])).rows;
  assert.equal(audit.length,1);assert.equal(audit[0].metadata_json.actorId,actor.id);assert.equal(audit[0].metadata_json.outcome,"denied");
});


test("CSV permits 500 final rows and rejects 501 with no exported body", async () => {
  const f=await registrationPIIFixture();const actor=await piiOperator([{role:"super_admin"}]);
  async function records(count:number,offset:number) {
    await pool.query(`WITH source AS (SELECT form_version_id FROM registration WHERE competition_id=$1 LIMIT 1),
      new_users AS (INSERT INTO "user"(id,name,email) SELECT gen_random_uuid(),'Limit-'||(n+$3)::text,gen_random_uuid()::text||'@example.invalid' FROM generate_series(1,$2) n RETURNING id,name)
      INSERT INTO registration(registration_no,competition_id,form_version_id,applicant_user_id,apply_mode,status,applicant_snapshot_json)
      SELECT 'LIM'||substr(md5(u.id::text),1,20),$1,source.form_version_id,u.id,'individual','submitted',jsonb_build_object('name',u.name) FROM new_users u CROSS JOIN source`,[f.a,count,offset]);
  }
  const route=`/api/admin/applications/export?competitionId=${f.a}`;
  await records(499,0);
  const allowed=await apiRequest(route,{headers:{cookie:actor.cookie}});assert.equal(allowed.status,200);assertSecurity(allowed,true);
  const rows=(await allowed.text()).trim().split(/\r?\n/);assert.equal(rows.length,501);
  await records(1,499);
  const denied=await apiRequest(route,{headers:{cookie:actor.cookie}});assert.equal(denied.status,413);assertSecurity(denied,true);assert.ok(!(await denied.text()).includes(f.marker));
});

test("authorized single and bulk review responses retain business behavior within the PII grant", async () => {
  const f=await registrationPIIFixture();const actor=await piiOperator([{role:"analytics_viewer"},{role:"competition_admin",competitionId:f.a}]);
  const headers={cookie:actor.cookie,origin,"x-csrf-token":csrf,"content-type":"application/json"};
  const response=await apiRequest(`/api/admin/applications/${f.number(f.a)}/review`,{method:"POST",headers,body:JSON.stringify({action:"approve",comment:"合成允许审核"})});
  assert.equal(response.status,200);assertSecurity(response,true);assert.equal((await response.json()).application.status,"approved");
  await pool.query("UPDATE registration SET status='submitted' WHERE competition_id=$1",[f.a]);
  const bulk=await apiRequest("/api/admin/applications",{method:"POST",headers,body:JSON.stringify({ids:[f.number(f.a)],competitionId:f.a,action:"approve",comment:"合成允许批量审核"})});
  assert.equal(bulk.status,200);assertSecurity(bulk,true);assert.equal((await bulk.json()).updated,1);
});

async function officialAwardHttpFixture() {
  const f = await registrationPIIFixture();
  const actor = await piiOperator([{ role: 'competition_admin', competitionId: f.a }]);
  await pool.query("UPDATE registration SET revision_no=1, applicant_snapshot_json=applicant_snapshot_json || jsonb_build_object('userId',applicant_user_id) WHERE competition_id=$1", [f.a]);
  await pool.query("INSERT INTO registration_revision(registration_id,revision_no,action_type,payload_snapshot_json,applicant_snapshot_json,form_version_id) SELECT id,1,'submit',payload_json,applicant_snapshot_json,form_version_id FROM registration WHERE competition_id=$1", [f.a]);
  const registration = (await pool.query('SELECT id FROM registration WHERE competition_id=$1', [f.a])).rows[0].id;
  const headers = { cookie: actor.cookie, origin, 'x-csrf-token': csrf, 'content-type': 'application/json' };
  const response = await apiRequest(`/api/admin/official-awards/imports?competitionId=${f.a}`, { method: 'POST', headers: { ...headers, 'idempotency-key': randomUUID() }, body: JSON.stringify({ competitionId: f.a, sourceKind: 'manual', sourceLabel: '合成确认来源', rowLayout: 'award_per_row', rows: [{ officialName: '=' + f.marker, levelRaw: '二等奖', awardKind: 'individual' }] }) });
  assert.equal(response.status, 201, await response.clone().text());
  const batch = await response.json();
  const batchPath = `/api/admin/official-awards/imports/${batch.batchId}`;
  const rowPath = `${batchPath}/rows/${batch.rows[0].rowId}`;
  const pointer = { registrationId: registration, revisionNo: 1, memberKind: 'applicant', memberPosition: 0 };
  return { f, actor, headers, batch, batchPath, rowPath, pointer };
}

async function officialAwardReadHttpFixture() {
  const f = await officialAwardHttpFixture();
  const drafts = [
    { awardKind: 'team', awardYear: 2026, subTrack: 'A', levelRaw: '二等奖', levelCode: 'second', teamName: '=SUM(1,1)', awardTitleRaw: "中文' %_\\奖", recipients: [{ officialName: '同名', studentNo: '000001', college: '获奖时学院' }, { officialName: '同名' }], advisorNames: ['+老师甲', '=老师乙'] },
    { awardKind: 'individual', awardYear: 2025, levelRaw: '金奖', officialName: '无报名学生' },
  ];
  const imported = await apiRequest(`/api/admin/official-awards/imports?competitionId=${f.f.a}`, { method: 'POST', headers: { ...f.headers, 'idempotency-key': randomUUID() }, body: JSON.stringify({ competitionId: f.f.a, sourceKind: 'manual', sourceLabel: '合成正式查询来源', rowLayout: 'award_per_row', rows: drafts }) });
  assert.equal(imported.status, 201, await imported.clone().text());
  const batch = await imported.json();
  for (const row of batch.rows) {
    const response = await apiRequest(`/api/admin/official-awards/imports/${batch.batchId}/rows/${row.rowId}`, { method: 'PATCH', headers: f.headers, body: JSON.stringify({ expectedVersion: 1, decision: 'manual', note: '逐个核实合成名单和老师', advisors: (row.fields.advisorNames ?? []).map((displayName: string, sourceAdvisorIndex: number) => ({ decision: 'manual', sourceAdvisorIndex, displayName })) }) });
    assert.equal(response.status, 200);
  }
  const committed = await apiRequest(`/api/admin/official-awards/imports/${batch.batchId}/commit`, { method: 'POST', headers: { ...f.headers, 'idempotency-key': randomUUID() }, body: JSON.stringify({ expectedBatchVersion: 3, selectedRowIds: batch.rows.map((row: { rowId: string }) => row.rowId), grouping: batch.rows.map((row: { rowId: string; fields: { awardKind: string; levelRaw: string } }) => ({ kind: row.fields.awardKind, levelRaw: row.fields.levelRaw, rowIds: [row.rowId] })) }) });
  assert.equal(committed.status, 200, await committed.clone().text());
  const result = await committed.json();
  return { ...f, path: `/api/admin/official-awards/competitions/${f.f.a}`, ids: result.createdAwardIds as string[] };
}

test('official roster HTTP: strict filters, cursor totals, both file protocols, formula neutralization and immediate corrections/voids', async () => {
  const f = await officialAwardReadHttpFixture();
  const headers = { cookie: f.actor.cookie };
  const response = await apiRequest(f.path + '?limit=1', { headers }); assert.equal(response.status, 200); assertSecurity(response, true);
  const first = await response.json();
  assert.equal(first.rowCount, 1); assert.equal(first.summary.awardCount, 2); assert.equal(first.summary.memberCount, 3); assert.equal(first.hasMore, true);
  assert.ok(!JSON.stringify(first).includes('000001'));
  const second = await (await apiRequest(f.path + '?limit=1&cursor=' + encodeURIComponent(first.nextCursor), { headers })).json();
  assert.equal(second.hasMore, false); assert.notEqual(second.items[0].awardId, first.items[0].awardId);
  const team = (await (await apiRequest(f.path + '?year=2026&level=second&subTrack=A', { headers })).json()).items[0];
  assert.equal(team.members.length, 2); assert.equal(team.advisors.length, 2); assert.equal(team.members[1].college, null);
  for (const query of ['?year=0', '?year=2026&year=2026', '?year=2026&awardYear=2026', '?level=bad', '?limit=101', '?limit=1.5', '?limit=0', '?sort=sql', '?cursor=invalid', '?unexpected=1']) {
    const invalid = await apiRequest(f.path + query, { headers }); assert.equal(invalid.status, 400, query); assertSecurity(invalid, true);
  }
  for (const q of ["中文' %_\\奖", '%_', '\\']) assert.equal((await (await apiRequest(f.path + '?q=' + encodeURIComponent(q), { headers })).json()).summary.awardCount, 1);
  assert.equal((await (await apiRequest(f.path + '?q=' + encodeURIComponent("' OR 1=1 --"), { headers })).json()).summary.awardCount, 0);
  for (const format of ['csv', 'xlsx']) for (const view of ['award', 'member']) {
    const file = await apiRequest(f.path + `/export?format=${format}&view=${view}&year=2026`, { headers });
    assert.equal(file.status, 200); assertSecurity(file, true);
    assert.equal(file.headers.get('content-type'), format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.match(file.headers.get('content-disposition')!, /^attachment; filename="official-awards-[a-f0-9-]+-(award|member)\.(csv|xlsx)"; filename\*=UTF-8''/);
    const bytes = Buffer.from(await file.arrayBuffer());
    if (format === 'csv') assert.ok(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])));
    const book = XLSX.read(bytes, { type: 'buffer' }), sheet = book.Sheets[book.SheetNames[0]], records = XLSX.utils.sheet_to_json<Record<string, string>>(sheet, { raw: false });
    assert.equal(records.length, view === 'award' ? 1 : 2); assert.equal(records[0]['团队名称'], "'=SUM(1,1)");
    assert.ok(!Object.keys(records[0]).some(key => /手机|电话|邮箱/.test(key)));
    for (const [key, cell] of Object.entries(sheet)) if (!key.startsWith('!')) assert.equal((cell as XLSX.CellObject).f, undefined);
    const audit = (await pool.query("SELECT metadata_json FROM event_log WHERE metadata_json->>'requestId'=$1", [file.headers.get('x-request-id')])).rows[0].metadata_json;
    assert.equal(audit.rowCount, records.length); assert.equal(audit.grantId, f.actor.grantIds[0]); assert.equal(audit.filterHash.length, 64);
  }
  assert.equal((await apiRequest(`/api/admin/official-awards/${team.awardId}`, { method: 'PATCH', headers: f.headers, body: JSON.stringify({ expectedVersion: 1, reason: '更正规范级别', fields: { levelCode: 'first' } }) })).status, 200);
  assert.equal((await (await apiRequest(f.path + '?year=2026&level=second', { headers })).json()).summary.awardCount, 0);
  assert.equal((await apiRequest(`/api/admin/official-awards/${team.awardId}/void`, { method: 'POST', headers: f.headers, body: JSON.stringify({ expectedVersion: 2, reason: '撤销后列表与下载排除' }) })).status, 200);
  assert.equal((await (await apiRequest(f.path + '?year=2026', { headers })).json()).summary.memberCount, 0);
  const empty = await apiRequest(f.path + '/export?format=csv&view=member&year=2026', { headers });
  assert.equal(empty.status, 200); const bytes = await empty.text(); assert.ok(bytes.includes('奖项ID')); assert.ok(!bytes.includes('同名'));
});

test('official roster HTTP: PII scope, stale claims, disabled/expired/revoked users, rate limits, audit failure and 413 fail closed', async () => {
  const f = await officialAwardReadHttpFixture(), headers = { cookie: f.actor.cookie };
  for (const route of [f.path, f.path + '/export?format=csv&view=award']) {
    assert.equal((await fetch(apiOrigin + route, { headers })).status, 403);
    assert.equal((await apiRequest(route)).status, 401);
    const actors = await Promise.all([
      piiOperator([{ role: 'competition_admin', competitionId: f.f.b }]), piiOperator([{ role: 'super_admin', expiresAt: new Date(0) }]), piiOperator([{ role: 'super_admin', revokedAt: new Date() }]),
      ...['temporary_admin', 'analytics_viewer', 'security_admin', 'supervisor', 'content_editor', 'student_user'].map(role => piiOperator([{ role }])),
    ]);
    for (const actor of actors) { const denied = await apiRequest(route, { headers: { cookie: actor.cookie } }); assert.equal(denied.status, 403); assertSecurity(denied, true); assert.ok(!(await denied.text()).includes('同名')); }
  }
  await pool.query("CREATE FUNCTION fail_roster_http_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic export audit failure'; END $$");
  await pool.query('CREATE TRIGGER fail_roster_http_audit BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION fail_roster_http_audit()');
  try {
    for (const route of [f.path, f.path + '/export?format=xlsx&view=member']) {
      const response = await apiRequest(route, { headers }); assert.equal(response.status, 503); assertSecurity(response, true); assert.equal(response.headers.get('content-disposition'), null); assert.ok(!(await response.text()).includes('同名'));
    }
  } finally { await pool.query('DROP TRIGGER fail_roster_http_audit ON event_log'); await pool.query('DROP FUNCTION fail_roster_http_audit()'); }
  const limiter = await piiOperator([{ role: 'competition_admin', competitionId: f.f.a }]);
  for (let i = 0; i < 10; i++) { const file = await apiRequest(f.path + '/export?format=csv&view=award', { headers: { cookie: limiter.cookie } }); assert.equal(file.status, 200); await file.arrayBuffer(); }
  const limited = await apiRequest(f.path + '/export?format=csv&view=award', { headers: { cookie: limiter.cookie } }); assert.equal(limited.status, 429); assertSecurity(limited, true); assert.ok(limited.headers.get('retry-after'));
  const limitedActor = await piiOperator([{ role: 'competition_admin', competitionId: f.f.a }]);
  const batch = (await pool.query('SELECT id FROM official_award_import_batch WHERE competition_id=$1 LIMIT 1', [f.f.a])).rows[0].id;
  await pool.query("INSERT INTO official_award(competition_id,origin_batch_id,award_kind) SELECT $1,$2,'team' FROM generate_series(1,501)", [f.f.a, batch]);
  const oversized = await apiRequest(f.path + '/export?format=xlsx&view=award', { headers: { cookie: limitedActor.cookie } }); assert.equal(oversized.status, 413); assertSecurity(oversized, true); assert.equal(oversized.headers.get('content-disposition'), null);
  await pool.query('UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1', [f.actor.id]);
  assert.equal((await apiRequest(f.path, { headers })).status, 403);
  await pool.query('UPDATE role_assignment SET revoked_at=NULL WHERE user_id=$1', [f.actor.id]);
  await pool.query("UPDATE \"user\" SET status='disabled' WHERE id=$1", [f.actor.id]);
  assert.ok([401, 403].includes((await apiRequest(f.path, { headers })).status));
});

test('official award files traverse trusted Web as real streams; public preview and anonymous access are denied', { skip: !webDirectory }, async () => {
  const f = await officialAwardReadHttpFixture();
  for (const format of ['csv', 'xlsx']) for (const view of ['award', 'member']) {
    const response = await fetch(origin + f.path + `/export?format=${format}&view=${view}&year=2026`, { headers: { cookie: f.actor.cookie } });
    assert.equal(response.status, 200); assertSecurity(response, true);
    assert.equal(response.headers.get('content-type'), format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.ok(response.headers.get('content-disposition')?.includes('attachment; filename="official-awards-'));
    const reader = response.body!.getReader(), chunks: Uint8Array[] = [];
    for (;;) { const next = await reader.read(); if (next.done) break; chunks.push(next.value); }
    const bytes = Buffer.concat(chunks); if (format === 'csv') assert.ok(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])));
    const book = XLSX.read(bytes, { type: 'buffer' }); assert.equal(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]).length, view === 'award' ? 1 : 2);
  }
  assert.equal((await fetch(previewOrigin + f.path + '/export?format=xlsx&view=member', { headers: { cookie: f.actor.cookie } })).status, 404);
  assert.equal((await fetch(origin + f.path + '/export?format=xlsx&view=member')).status, 401);
  const list = await fetch(origin + f.path + '?year=2026', { headers: { cookie: f.actor.cookie } }); assert.equal(list.status, 200); assert.equal((await list.json()).summary.awardCount, 1);
});

test('official BFF accepts API UUID spellings and v7 IDs with actual list and export responses', { skip: !webDirectory }, async () => {
  const actor = await piiOperator([{ role: 'super_admin' }]);
  const random = randomUUID();
  const v7 = random.slice(0, 14) + '7' + random.slice(15);
  for (const id of [randomUUID(), v7]) {
    await pool.query("INSERT INTO competition(id,slug,title,category,summary,department) VALUES($1,$2,'UUID契约合成赛事','合成','摘要','学院')", [id, id]);
    for (const spelling of [id, id.toUpperCase()]) {
      const pathname = `/api/admin/official-awards/competitions/${spelling}`;
      const headers = { cookie: actor.cookie };
      const direct = await apiRequest(pathname, { headers });
      assert.equal(direct.status, 200, await direct.clone().text());
      const relayed = await request(pathname, { headers });
      assert.equal(relayed.status, 200, await relayed.clone().text());
      assert.deepEqual(await relayed.json(), await direct.json());
      for (const format of ['csv', 'xlsx']) {
        const download = await request(pathname + `/export?view=award&format=${format}`, { headers });
        assert.equal(download.status, 200, await download.clone().text());
        const bytes = Buffer.from(await download.arrayBuffer());
        assert.ok(bytes.length > 0);
        assert.equal(XLSX.utils.sheet_to_json(XLSX.read(bytes, { type: 'buffer' }).Sheets[format === 'xlsx' ? '奖项名单' : 'Sheet1']).length, 0);
      }
    }
  }
});

test('official Web page contract traverses real BFF GET/PATCH/void and preserves concurrent additions', { skip: !webDirectory }, async () => {
  const contractPath = path.join(webDirectory!, 'src/lib/contracts/official-awards.ts');
  assert.ok((await stat(contractPath)).isFile(), 'Configured companion Web must provide the official roster consumer; run test:contracts before HTTP tests.');
  const { parseOfficialAwardList } = await import(pathToFileURL(contractPath).href);
  const { buildAwardCorrection, toDrafts } = await import(pathToFileURL(path.join(webDirectory!, 'src/lib/official-awards/members.ts')).href);
  const f = await officialAwardReadHttpFixture();
  const read = async () => {
    const response = await request(f.path + '?year=2026', { headers: { cookie: f.actor.cookie } });
    assert.equal(response.status, 200, await response.clone().text());
    return parseOfficialAwardList(await response.json());
  };
  const initial = await read(), base = initial.items[0];
  assert.equal(initial.competitionId, f.f.a); assert.equal(initial.permissions.canCorrect, true);
  assert.equal(base.members[0].name, '同名'); assert.equal(base.members[0].source, 'official');
  const draft = { levelCode: base.levelCode, subTrack: base.subTrack ?? '', teamName: base.teamName ?? '', reason: '真实 Web 契约核对', members: toDrafts(base.members), advisors: [{ advisorId: base.advisors[1].advisorId, name: base.advisors[1].name, college: '' }] };
  draft.members[0].grade = '更正年级';
  const changed = await apiRequest(`/api/admin/official-awards/${base.awardId}`, { method: 'PATCH', headers: f.headers, body: JSON.stringify({ expectedVersion: base.version, reason: '他人新增成员', fields: {}, members: [{ operation: 'create', fields: { officialName: '并发新增学生' } }] }) });
  assert.equal(changed.status, 200);
  const stale = await request(`/api/admin/official-awards/${base.awardId}`, { method: 'PATCH', headers: f.headers, body: JSON.stringify(buildAwardCorrection(base, base, draft)) });
  assert.equal(stale.status, 409);
  const latest = (await read()).items[0];
  const response = await request(`/api/admin/official-awards/${base.awardId}`, { method: 'PATCH', headers: f.headers, body: JSON.stringify(buildAwardCorrection(base, latest, draft)) });
  assert.equal(response.status, 200, await response.clone().text());
  const corrected = (await read()).items[0];
  assert.equal(corrected.version, 3); assert.equal(corrected.members.length, 3); assert.equal(corrected.members[0].grade, '更正年级');
  assert.equal(corrected.advisors.length, 1); assert.equal(corrected.advisors[0].advisorId, base.advisors[1].advisorId);
  assert.equal((await pool.query('SELECT official_name FROM official_award_advisor WHERE id=$1', [base.advisors[1].advisorId])).rows[0].official_name, '=老师乙');
  for (const format of ['csv', 'xlsx']) {
    const download = await request(f.path + `/export?year=2026&view=member&format=${format}`, { headers: { cookie: f.actor.cookie } });
    assert.equal(download.status, 200); const bytes = Buffer.from(await download.arrayBuffer());
    const workbook = XLSX.read(bytes, { type: 'buffer' });
    assert.equal(XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]).length, 3);
  }
  const voided = await request(`/api/admin/official-awards/${base.awardId}/void`, { method: 'POST', headers: f.headers, body: JSON.stringify({ expectedVersion: corrected.version, reason: '配对核对后撤销' }) });
  assert.equal(voided.status, 200); assert.equal((await read()).items.length, 0);
});

test('official award commands HTTP require an explicit advisor decision even when source names exist', async () => {
  const f = await officialAwardHttpFixture();
  const response = await apiRequest(`/api/admin/official-awards/imports?competitionId=${f.f.a}`, { method: 'POST', headers: { ...f.headers, 'idempotency-key': randomUUID() }, body: JSON.stringify({ competitionId: f.f.a, sourceKind: 'manual', sourceLabel: '合成老师待审来源', rowLayout: 'award_per_row', rows: [{ officialName: '合成学生', awardKind: 'individual', levelRaw: '二等奖', advisorNames: ['待核对老师'] }] }) });
  assert.equal(response.status, 201); const batch = await response.json();
  const rowPath = `/api/admin/official-awards/imports/${batch.batchId}/rows/${batch.rows[0].rowId}`;
  const pending = await apiRequest(rowPath, { method: 'PATCH', headers: f.headers, body: JSON.stringify({ expectedVersion: 1, decision: 'manual', note: '仅核实学生' }) });
  assert.equal(pending.status, 200); assert.equal((await pending.json()).rowStatus, 'pending');
  const ready = await apiRequest(rowPath, { method: 'PATCH', headers: f.headers, body: JSON.stringify({ expectedVersion: 2, decision: 'manual', advisors: [], note: '人工明确没有获奖指导老师' }) });
  assert.equal(ready.status, 200); assert.equal((await ready.json()).rowStatus, 'ready');
});

test('official award commands HTTP: current scoped identity, candidates, strict body, CSRF, versions, replay, correction and void', async () => {
  const f = await officialAwardHttpFixture();
  const candidate = await apiRequest(f.rowPath + '/candidates', { headers: { cookie: f.actor.cookie } });
  assert.equal(candidate.status, 200); assertSecurity(candidate, true);
  const suggestion = await candidate.json(); assert.equal(suggestion.rowStatus, 'suggested');
  assert.ok(!JSON.stringify(suggestion).includes('@synthetic-student')); assert.ok(!JSON.stringify(suggestion).includes('+13800000000'));
  const patch = { expectedVersion: 1, decision: 'choose_candidate', sourceRecipientIndex: 0, candidate: f.pointer, fields: { college: '人工更正学院' }, advisors: [], note: '核对官方原文和指定报名，明确无指导老师' };
  const csrfDenied = await apiRequest(f.rowPath, { method: 'PATCH', headers: { cookie: f.actor.cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(patch) });
  assert.equal(csrfDenied.status, 403); assertSecurity(csrfDenied, true);
  const forged = await apiRequest(f.rowPath, { method: 'PATCH', headers: f.headers, body: JSON.stringify({ ...patch, actorId: adminId, personId: randomUUID(), role: 'super_admin' }) });
  assert.equal(forged.status, 400); assertSecurity(forged, true);
  const ready = await apiRequest(f.rowPath, { method: 'PATCH', headers: f.headers, body: JSON.stringify(patch) });
  assert.equal(ready.status, 200, await ready.clone().text()); assertSecurity(ready, true);
  assert.equal((await ready.json()).rowStatus, 'ready');
  const restored = await (await apiRequest(f.rowPath + '/candidates', { headers: { cookie: f.actor.cookie } })).json();
  assert.equal(restored.corrected.college, '人工更正学院'); assert.equal(restored.official.college, undefined);
  assert.equal(restored.selectedCandidate.registrationId, f.pointer.registrationId);
  assert.equal((await apiRequest(f.rowPath, { method: 'PATCH', headers: f.headers, body: JSON.stringify(patch) })).status, 409);
  const commit = { expectedBatchVersion: 2, selectedRowIds: [f.batch.rows[0].rowId], grouping: [{ kind: 'individual', rowIds: [f.batch.rows[0].rowId], levelRaw: '二等奖' }] };
  const key = randomUUID(), headers = { ...f.headers, 'idempotency-key': key };
  assert.equal((await apiRequest(f.batchPath + '/commit', { method: 'POST', headers: f.headers, body: JSON.stringify(commit) })).status, 400);
  const confirms = await Promise.all([0, 1].map(() => apiRequest(f.batchPath + '/commit', { method: 'POST', headers, body: JSON.stringify(commit) })));
  assert.deepEqual(confirms.map(v => v.status), [200, 200]);
  const result = await confirms[0].json(); assert.deepEqual(await confirms[1].json(), result);
  const awardId = result.createdAwardIds[0], awardPath = `/api/admin/official-awards/${awardId}`;
  const corrected = await apiRequest(awardPath, { method: 'PATCH', headers: f.headers, body: JSON.stringify({ expectedVersion: 1, reason: '人工校正分类', fields: { levelCode: 'second', teamName: "'); DROP TABLE competition; --" } }) });
  assert.equal(corrected.status, 200, await corrected.clone().text());
  assert.equal((await apiRequest(awardPath, { method: 'PATCH', headers: f.headers, body: JSON.stringify({ expectedVersion: 2, reason: '禁止覆盖官方原文', fields: { levelRaw: '覆盖' } }) })).status, 400);
  const voided = await apiRequest(awardPath + '/void', { method: 'POST', headers: f.headers, body: JSON.stringify({ expectedVersion: 2, reason: '核对后撤销，保留历史' }) });
  assert.equal(voided.status, 200); assertSecurity(voided, true);
  assert.equal((await voided.json()).status, 'voided');
  assert.equal((await pool.query('SELECT count(*)::int n FROM official_award WHERE competition_id=$1 AND status=\'confirmed\'', [f.f.a])).rows[0].n, 0);
  assert.equal((await pool.query('SELECT count(*)::int n FROM official_award_member WHERE award_id=$1', [awardId])).rows[0].n, 1);
  assert.ok((await pool.query('SELECT count(*)::int n FROM official_award_audit_log WHERE subject_id=$1', [awardId])).rows[0].n >= 3);
});

test('official award commands HTTP: every method rejects missing service/user, foreign scope, expired/revoked and non-PII roles', async () => {
  const f = await officialAwardHttpFixture();
  const routes: [string, string][] = [['GET', f.rowPath + '/candidates'], ['PATCH', f.rowPath], ['POST', f.batchPath + '/commit'], ['PATCH', `/api/admin/official-awards/${randomUUID()}`], ['POST', `/api/admin/official-awards/${randomUUID()}/void`]];
  const deniedActors = await Promise.all([
    piiOperator([{ role: 'competition_admin', competitionId: f.f.b }]),
    piiOperator([{ role: 'super_admin', expiresAt: new Date(0) }]),
    piiOperator([{ role: 'super_admin', revokedAt: new Date() }]),
    ...['temporary_admin', 'analytics_viewer', 'security_admin', 'supervisor', 'student_user', 'content_editor'].map(role => piiOperator([{ role }])),
  ]);
  for (const [method, route] of routes) {
    const options = { method, headers: f.headers, ...(method === 'GET' ? {} : { body: '{}' }) };
    const noService = await fetch(apiOrigin + route, options); assert.equal(noService.status, 403); assertSecurity(noService, true);
    const anonymous = await apiRequest(route, { ...options, headers: { ...f.headers, cookie: `competition_csrf_token=${csrf}` } }); assert.equal(anonymous.status, 401); assertSecurity(anonymous, true);
    for (const actor of deniedActors) {
      const response = await apiRequest(route, { ...options, headers: { ...f.headers, cookie: actor.cookie } });
      assert.ok([403, 404].includes(response.status)); assertSecurity(response, true);
      assert.ok(!(await response.text()).includes(f.f.marker));
    }
  }
  await pool.query('UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1', [f.actor.id]);
  assert.equal((await apiRequest(f.rowPath + '/candidates', { headers: { cookie: f.actor.cookie } })).status, 403);
});

test('official award commands HTTP: read/write audit failure is 503 with no facts; stream limit and per-scope rate limit', async () => {
  const f = await officialAwardHttpFixture();
  await pool.query("CREATE FUNCTION fail_http_award_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$");
  try {
    await pool.query('CREATE TRIGGER fail_http_award_audit BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION fail_http_award_audit()');
    const denied = await apiRequest(f.rowPath + '/candidates', { headers: { cookie: f.actor.cookie } });
    assert.equal(denied.status, 503); assertSecurity(denied, true); assert.ok(!(await denied.text()).includes(f.f.marker));
    await pool.query('DROP TRIGGER fail_http_award_audit ON event_log');
    const patch = { expectedVersion: 1, decision: 'manual', advisors: [], note: '人工核验' };
    await pool.query('CREATE TRIGGER fail_http_award_audit BEFORE INSERT ON official_award_audit_log FOR EACH ROW EXECUTE FUNCTION fail_http_award_audit()');
    const failed = await apiRequest(f.rowPath, { method: 'PATCH', headers: f.headers, body: JSON.stringify(patch) });
    assert.equal(failed.status, 503); assertSecurity(failed, true);
    assert.equal((await pool.query('SELECT version FROM official_award_import_row WHERE id=$1', [f.batch.rows[0].rowId])).rows[0].version, 1);
    await pool.query('DROP TRIGGER fail_http_award_audit ON official_award_audit_log');
    const oversized = await apiRequest(f.rowPath, { method: 'PATCH', headers: f.headers, body: JSON.stringify({ ...patch, note: 'x'.repeat(256 * 1024) }) });
    assert.equal(oversized.status, 413); assertSecurity(oversized, true);
    for (let i = 0; i < 28; i++) await apiRequest(f.rowPath, { method: 'PATCH', headers: f.headers, body: JSON.stringify(patch) });
    const limited = await apiRequest(f.rowPath, { method: 'PATCH', headers: f.headers, body: JSON.stringify(patch) });
    assert.equal(limited.status, 429); assertSecurity(limited, true); assert.ok(limited.headers.get('retry-after'));
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS fail_http_award_audit ON event_log');
    await pool.query('DROP TRIGGER IF EXISTS fail_http_award_audit ON official_award_audit_log');
    await pool.query('DROP FUNCTION fail_http_award_audit()');
  }
});

if (process.env.OFFICIAL_AWARDS_WRITES_ENABLED === "false") test("official awards read-only HTTP retains scope, preview and downloads but refuses new drafts before parsing", async () => {
  const { a, b } = await registrationPIIFixture();
  const actor = await piiOperator([{ role: "competition_admin", competitionId: a }]);
  const headers = { cookie: actor.cookie, origin, "x-csrf-token": csrf, "content-type": "application/json" };
  const capabilities = (await (await apiRequest("/api/me/session", { headers })).json()).user.capabilities;
  assert.equal(capabilities.canReadOfficialAwards, true);
  assert.equal(capabilities.canManageOfficialAwards, false);
  const prefix = "/api/admin/official-awards/";
  const post = { method: "POST", headers, body: "{broken" };
  assert.equal((await request(prefix + "imports?competitionId=" + b, post)).status, 403);
  const blocked = await request(prefix + "imports?competitionId=" + a, post);
  assert.equal(blocked.status, 503); assertSecurity(blocked, true);
  assert.equal((await blocked.json()).code, "AWARD_READ_ONLY");
  const body = JSON.stringify({ competitionId: a, sourceKind: "paste", sourceLabel: "合成只读预览", rowLayout: "award_per_row", text: "合成姓名" });
  assert.equal((await request(prefix + "imports/preview?competitionId=" + a, { ...post, body })).status, 200);
  const roster = prefix + "competitions/" + a;
  assert.deepEqual((await (await request(roster, { headers })).json()).permissions, { canExport: true, canCorrect: false, canVoid: false });
  const download = await request(roster + "/export?format=csv&view=award", { headers });
  assert.equal(download.status, 200); assertSecurity(download, true);
  assert.equal(Buffer.from(await download.arrayBuffer()).subarray(0, 3).toString("hex"), "efbbbf");
  assert.equal((await pool.query("SELECT id FROM official_award_import_batch WHERE competition_id=$1", [a])).rowCount, 0);
});

test("official award imports enforce scope before parsing and advertise only current scoped capabilities", async () => {
  const f = await registrationPIIFixture();
  const route = `/api/admin/official-awards/imports?competitionId=${f.a}`;
  const headers = { cookie: adminCookie, origin, "x-csrf-token": csrf, "content-type": "application/json", "idempotency-key": randomUUID() };
  const noService = await fetch(apiOrigin + route, { method: "POST", headers, body: "{broken" });
  assert.equal(noService.status, 403); assertSecurity(noService, true);
  const noSession = await apiRequest(route, { method: "POST", headers: { ...headers, cookie: `competition_csrf_token=${csrf}` }, body: "{broken" });
  assert.equal(noSession.status, 401);
  for (const grants of [[], [{ role: "content_editor" }], [{ role: "temporary_admin" }], [{ role: "supervisor" }], [{ role: "analytics_viewer" }, { role: "competition_admin", competitionId: f.b }], [{ role: "business_admin", expiresAt: new Date(0) }], [{ role: "super_admin", revokedAt: new Date() }]]) {
    const actor = await piiOperator(grants);
    const denied = await apiRequest(route, { method: "POST", headers: { ...headers, cookie: actor.cookie }, body: "{broken" });
    assert.equal(denied.status, 403); assertSecurity(denied, true); assert.ok(!(await denied.text()).includes(f.marker));
    const session = await apiRequest('/api/me/session', { headers: { cookie: actor.cookie } });
    const scope = (await session.json()).user.capabilities;
    assert.equal(scope.officialAwardsCompetitionIds.includes(f.a), false);
    const selector = await apiRequest("/api/admin/competitions?projection=official-awards", { headers: { cookie: actor.cookie } });
    if (scope.canReadOfficialAwards) {
      assert.equal(selector.status, 200);
      assert.ok((await selector.json()).competitions.every((item: { id: string }) => item.id !== f.a));
    } else {
      assert.equal(selector.status, 403);
    }
  }
  const allowed = await piiOperator([{ role: "business_admin", competitionId: f.a }]);
  const capability = (await (await apiRequest('/api/me/session', { headers: { cookie: allowed.cookie } })).json()).user.capabilities;
  assert.equal(capability.canReadOfficialAwards, true); assert.deepEqual(capability.officialAwardsCompetitionIds, [f.a]);
  assert.equal(capability.canAccessDashboard, true);
  assert.equal(capability.canReadRegistrationPII, true);
  assert.equal(capability.canReadBusinessManagement, false);
  const options = await apiRequest("/api/admin/competitions?projection=official-awards", { headers: { cookie: allowed.cookie } });
  assert.equal(options.status, 200); assertSecurity(options, true);
  assert.deepEqual((await options.json()).competitions.map((item: { id: string }) => item.id), [f.a]);
  for (const suffix of ["", "?projection=options"]) {
    assert.equal((await apiRequest("/api/admin/competitions" + suffix, { headers: { cookie: allowed.cookie } })).status, 403);
  }
  assert.equal((await apiRequest("/api/admin/competitions?projection=official-awards&ids=all", { headers: { cookie: allowed.cookie } })).status, 400);
  const malformed = await apiRequest(route, { method: "POST", headers: { ...headers, cookie: allowed.cookie }, body: "{broken" });
  assert.equal(malformed.status, 400); assert.equal((await malformed.json()).code, 'INVALID_INPUT');
  for (const changed of [{ origin: 'https://foreign.invalid' }, { 'x-csrf-token': 'wrong' }]) {
    const result = await apiRequest(route, { method: 'POST', headers: { ...headers, ...changed }, body: '{}' });
    assert.equal(result.status, 403); assertSecurity(result, true);
  }
  await pool.query("UPDATE \"user\" SET status='disabled' WHERE id=$1", [allowed.id]);
  assert.equal((await apiRequest(route, { method: 'POST', headers: { ...headers, cookie: allowed.cookie }, body: '{}' })).status, 401);
});

test("official source previews and competition progress reject foreign grants, malformed scope and failed audit without exposing drafts", async () => {
  const f = await registrationPIIFixture();
  const actor = await piiOperator([{ role: "competition_admin", competitionId: f.a }]);
  const headers = { cookie: actor.cookie, origin, "x-csrf-token": csrf, "content-type": "application/json" };
  const prefix = "/api/admin/official-awards/";
  const progress = prefix + "competitions?ids=" + f.a;
  const route = prefix + "imports/preview?competitionId=" + f.a;
  const body = JSON.stringify({ competitionId: f.a, sourceKind: "paste", sourceLabel: "合成草稿", rowLayout: "award_per_row",
    text: "姓名\t学号\n" + Array.from({ length: 101 }, (_, i) => "测试" + i + "\t0000135799").join("\n") });
  const preview = { method: "POST", headers, body };
  for (const [url, options] of [[route, preview], [progress, { headers }]] as const) {
    const direct = await fetch(apiOrigin + url, options);
    assert.equal(direct.status, 403); assertSecurity(direct, true);
    assert.equal((await apiRequest(url, { ...options, headers: { ...headers, cookie: `competition_csrf_token=${csrf}` } })).status, 401);
    assert.equal((await apiRequest(url.replace(f.a, f.b), options)).status, 403);
    assert.equal((await apiRequest(url + "&unexpected=1", options)).status, 400);
  }
  for (const changes of [{ origin: "https://foreign.invalid" }, { "x-csrf-token": "wrong" }]) {
    assert.equal((await apiRequest(route, { ...preview, headers: { ...headers, ...changes } })).status, 403);
  }
  assert.equal((await apiRequest(progress + "," + f.b, { headers })).status, 403);
  assert.equal((await apiRequest(progress + "&draftsFor=" + f.b, { headers })).status, 400);
  const oversized = await apiRequest(route, { ...preview, body: JSON.stringify({ competitionId: f.a, sourceKind: "manual",
    sourceLabel: "合成大批次", rowLayout: "award_per_row", rows: Array(1001).fill({ officialName: "合成" }) }) });
  assert.equal(oversized.status, 413);
  const result = await apiRequest(route, preview);
  assert.equal(result.status, 200); assertSecurity(result, true);
  const page = await result.json();
  assert.equal(page.total, 101); assert.equal(page.rows.length, 100); assert.equal(page.nextCursor, 101);
  assert.doesNotMatch(JSON.stringify(page), /0000135799|Ciphertext|sourceFileKey/);
  assert.equal((await (await apiRequest(route + "&cursor=101", preview)).json()).rows[0].rowNo, 102);
  const read = async () => (await apiRequest(progress + "&draftsFor=" + f.a, { headers })).json();
  assert.equal((await read()).items[0].lastImport, null);
  const created = await apiRequest(route.replace("/preview?", "?"), { ...preview, headers: { ...headers, "idempotency-key": randomUUID() } });
  assert.equal(created.status, 201);
  const { batchId } = await created.json();
  const stats = await read();
  assert.equal(stats.items[0].confirmed, 0); assert.equal(stats.items[0].pending, 101);
  assert.equal(stats.drafts.length, 1); assert.equal(stats.drafts[0].batchId, batchId);
  assert.deepEqual((await (await apiRequest(route, preview)).json()).duplicateBatchIds, [batchId]);
  const batch = await apiRequest(prefix + "imports/" + batchId, { headers });
  assert.deepEqual((await batch.json()).rows[0].matchStatuses, ["unmatched"]);
  await pool.query("CREATE FUNCTION fail_award_read() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type IN ('admin.official_awards.progress','admin.official_awards.source_previewed') THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$");
  try {
    await pool.query("CREATE TRIGGER fail_award_read BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION fail_award_read()");
    for (const failed of [await apiRequest(route, preview), await apiRequest(progress, { headers })]) {
      assert.equal(failed.status, 503); assertSecurity(failed, true);
      assert.doesNotMatch(await failed.text(), /合成草稿|0000135799|测试0|synthetic audit failure/);
    }
  } finally { await pool.query("DROP TRIGGER IF EXISTS fail_award_read ON event_log"); await pool.query("DROP FUNCTION fail_award_read()"); }
  await pool.query("UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1", [actor.id]);
  assert.equal((await apiRequest(route, preview)).status, 403);
  assert.equal((await apiRequest(progress, { headers })).status, 403);
});

test("official award JSON/CSV/XLSX/manual/reference HTTP create only recoverable private drafts with scoped preview", async () => {
  const f = await registrationPIIFixture();
  const route = `/api/admin/official-awards/imports?competitionId=${f.a}`;
  const operator = await piiOperator([{ role: 'competition_admin', competitionId: f.a }]);
  const base = { competitionId: f.a, sourceKind: 'paste', sourceLabel: '合成名单', rowLayout: 'member_per_row', text: "' OR 1=1 --\n'); DROP TABLE official_award; --" };
  const headers = { cookie: operator.cookie, origin, 'x-csrf-token': csrf, 'idempotency-key': randomUUID() };
  const create = (payload: object, key = randomUUID()) => apiRequest(route, { method: 'POST', headers: { ...headers, 'idempotency-key': key, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const key = randomUUID();
  const [a,b] = await Promise.all([create(base, key), create(base, key)]);
  assert.deepEqual([a.status,b.status].sort(), [200,201]);
  const first = await a.json(), second = await b.json();
  assert.equal(first.batchId, second.batchId); assert.equal(first.counts.confirmed, 0); assert.equal(first.rows[0].fields.awardKind, undefined);
  assertSecurity(a, true);
  assert.equal((await create({ ...base, text: '更正版本' }, key)).status, 409);
  const duplicate = await create(base); assert.equal(duplicate.status, 201); assert.ok((await duplicate.json()).duplicateBatchIds.includes(first.batchId));
  const manual = await create({ ...base, sourceKind: 'manual', text: undefined, rowLayout: 'award_per_row', rows: [{ awardKind: 'team', recipients: [{ officialName: '合成甲', studentNo: '0000123456' }, { officialName: '合成乙' }], advisorNames: ['合成老师甲','合成老师乙'] }] });
  assert.equal(manual.status, 201); const manualPreview = await manual.json();
  assert.equal(manualPreview.rows[0].fields.recipients.length, 2); assert.ok(!JSON.stringify(manualPreview).includes('0000123456'));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['姓名','学号'],['合成甲','00123']]), '数据');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['姓名'],['合成乙']]), '第二页');
  const xlsxBytes = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toBuffer();
  for (const [kind, name, mime, bytes, extra] of [
    ['csv','名单.csv','text/csv',Buffer.from('\uFEFF姓名,学号\r\n合成甲,00123\r\n'),{}],
    ['xlsx','名单.xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',xlsxBytes,{ sheet: '数据' }],
    ['reference','来源.png','image/png',png,{ text: '合成甲' }],
  ] as const) {
    const form = new FormData();
    form.set('metadata', JSON.stringify({ ...base, sourceKind: kind, text: undefined, ...extra }));
    form.set('file', new File([new Uint8Array(bytes)], name, { type: mime }));
    const response = await apiRequest(route, { method: 'POST', headers: { ...headers, 'idempotency-key': randomUUID() }, body: form, signal: AbortSignal.timeout(15000) });
    assert.equal(response.status, 201, await response.clone().text()); assertSecurity(response, true);
  }
  const preview = await apiRequest(`/api/admin/official-awards/imports/${first.batchId}?limit=1`, { headers });
  const page = await preview.json(); assert.equal(page.rows.length,1); assert.ok(page.nextCursor);
  const cross = await piiOperator([{ role: 'competition_admin', competitionId: f.b }]);
  const denied = await apiRequest(`/api/admin/official-awards/imports/${first.batchId}`, { headers: { cookie: cross.cookie } });
  assert.equal(denied.status,403); assert.ok(!(await denied.text()).includes('OR 1=1'));
  const source = (await pool.query('SELECT source_file_key FROM official_award_import_batch WHERE id=$1',[first.batchId])).rows[0].source_file_key;
  const generic = await apiRequest('/api/uploads?key='+encodeURIComponent(source), { headers: { cookie: adminCookie } });
  assert.ok(generic.status >= 400); assert.ok(!(await generic.text()).includes('OR 1=1'));
  const deleted = await apiRequest(`/api/admin/competitions/${f.a}`, { method:'DELETE', headers: { ...headers, cookie:adminCookie } });
  assert.equal(deleted.status,409);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM official_award WHERE competition_id=$1',[f.a])).rows[0].n,0);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM official_award_member m JOIN official_award a ON a.id=m.award_id WHERE a.competition_id=$1',[f.a])).rows[0].n,0);
});

test("official award HTTP rejects oversized streams, unsupported formats and returns 429 without PII", async () => {
  const f = await registrationPIIFixture();
  const operator = await piiOperator([{ role:'super_admin' }]);
  const route = `/api/admin/official-awards/imports?competitionId=${f.a}`;
  const headers = { cookie:operator.cookie, origin, 'x-csrf-token':csrf, 'idempotency-key':randomUUID() };
  const base = { competitionId:f.a, sourceKind:'paste', sourceLabel:'合成', rowLayout:'member_per_row', text:'合成甲' };
  for (const payload of [{...base, arbitrary:'x'}, {...base, text:Array(1001).fill('合成').join('\n')}, {...base, rows:[{officialName:'甲',personId:randomUUID()}]}]) {
    const response = await apiRequest(route,{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(payload)});
    assert.ok([400,413].includes(response.status)); assertSecurity(response,true);
  }
  const oversized = new ReadableStream<Uint8Array>({ start(controller) { for (let i=0;i<7;i++) controller.enqueue(new Uint8Array(1024*1024).fill(32)); controller.close(); } });
  const large = await apiRequest(route,{method:'POST',headers:{...headers,'content-type':'application/json'},body:oversized,duplex:'half'} as RequestInit);
  assert.equal(large.status,413); assertSecurity(large,true);
  const badFile = new FormData(); badFile.set('metadata',JSON.stringify({...base,sourceKind:'csv',text:undefined})); badFile.set('file',new File(['<svg/>'],'bad.csv',{type:'text/csv'}));
  assert.equal((await apiRequest(route,{method:'POST',headers,body:badFile})).status,422);
  let limited:Response|undefined;
  for(let i=0;i<12;i++) { const result=await apiRequest(route,{method:'POST',headers:{...headers,'idempotency-key':randomUUID(),'content-type':'application/json'},body:JSON.stringify(base)}); if(result.status===429) {limited=result;break;} }
  assert.ok(limited); assertSecurity(limited,true); assert.ok(limited.headers.get('retry-after')); assert.equal((await limited.json()).code,'RATE_LIMITED');
});

test("official award HTTP audit failures return 503 and no preview content or sensitive error logs", async () => {
  const f = await registrationPIIFixture();
  const headers = { cookie:adminCookie, origin, 'x-csrf-token':csrf, 'idempotency-key':randomUUID(), 'content-type':'application/json' };
  const route = `/api/admin/official-awards/imports?competitionId=${f.a}`;
  const body = JSON.stringify({ competitionId:f.a, sourceKind:'paste', sourceLabel:'合成', rowLayout:'member_per_row', text:'PRIVATE-SYNTHETIC-MARKER-001' });
  await pool.query("CREATE FUNCTION award_http_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='admin.official_awards.previewed' THEN RAISE EXCEPTION 'PRIVATE-SYNTHETIC-MARKER-001'; END IF; RETURN NEW; END $$");
  try {
    await pool.query('CREATE TRIGGER award_http_fail BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION award_http_fail()');
    const response = await apiRequest(route,{method:'POST',headers,body});
    assert.equal(response.status,503); assertSecurity(response,true); assert.ok(!(await response.text()).includes('PRIVATE-SYNTHETIC-MARKER-001'));
    assert.ok(!serverOutput.includes('PRIVATE-SYNTHETIC-MARKER-001'));
  } finally { await pool.query('DROP TRIGGER IF EXISTS award_http_fail ON event_log'); await pool.query('DROP FUNCTION award_http_fail()'); }
});

async function officialReportHttpFixture() {
  const f = await officialAwardHttpFixture();
  const personId = randomUUID(), otherPersonId = randomUUID(), awardId = randomUUID();
  await pool.query(`INSERT INTO official_award_person(id,user_id,verified_name,verify_method) VALUES($1,$2,'本人合成学生','account'),($3,NULL,'同名合成学生','manual')`, [personId, f.f.owner, otherPersonId]);
  await pool.query(`INSERT INTO official_award(id,competition_id,origin_batch_id,award_kind,award_title_raw,award_year) VALUES($1,$2,$3,'team','=合成奖%_!',2026)`, [awardId, f.f.a, f.batch.batchId]);
  await pool.query(`INSERT INTO official_award_member(award_id,sort_order,person_id,official_name,display_name,identity_state,snapshot_source,college_snapshot)
    VALUES($1,0,$2,'本人合成学生','=本人合成学生','verified','official','甲学院'),($1,1,$3,'队友机密','队友机密','verified','official','乙学院'),($1,2,NULL,'未知学生','未知学生','unverified','unknown',NULL)`, [awardId, personId, otherPersonId]);
  const ownerCookie = `${cookieName}=${await encode({ token: { uid: f.f.owner }, secret, salt: cookieName })}`;
  const summary = `/api/admin/official-awards/summary?dimension=college&competitionId=${f.f.a}`;
  return { ...f, personId, otherPersonId, awardId, ownerCookie, summary };
}

test('official reports HTTP: service/current grants, scoped aggregates, person visibility and self-only binding', async () => {
  const f = await officialReportHttpFixture();
  const routes = [f.summary, `/api/admin/official-awards/persons/${f.personId}`, '/api/me/official-awards', f.summary.replace('/summary?', '/summary/export?') + '&format=csv', '/api/me/official-awards/export?format=xlsx'];
  for (const route of routes) {
    const untrusted = await fetch(apiOrigin + route, { headers: { cookie: f.actor.cookie } }); assert.equal(untrusted.status, 403); assertSecurity(untrusted, true);
    const anonymous = await apiRequest(route); assert.equal(anonymous.status, 401); assertSecurity(anonymous, true);
  }
  const response = await apiRequest(f.summary, { headers: { cookie: f.actor.cookie } }); assert.equal(response.status, 200, await response.clone().text()); assertSecurity(response, true);
  const report = await response.json(); assert.deepEqual(report.totals, { awardCount: 1, memberCount: 3, verifiedPersonCount: 2, unverifiedMemberCount: 1 });
  const self = await apiRequest('/api/me/official-awards', { headers: { cookie: f.ownerCookie } }); assert.equal(self.status, 200); assertSecurity(self, true);
  const own = await self.json(); assert.equal(own.personId, f.personId); assert.equal(own.total, 1); assert.ok(!JSON.stringify(own).includes('队友机密'));
  const stranger = await apiRequest('/api/me/official-awards', { headers: { cookie: studentCookie } }); assert.equal((await stranger.json()).total, 0);
  assert.equal((await apiRequest(`/api/me/official-awards?personId=${f.otherPersonId}`, { headers: { cookie: f.ownerCookie } })).status, 400);
  assert.equal((await apiRequest(`/api/admin/official-awards/persons/${f.personId}`, { headers: { cookie: f.ownerCookie } })).status, 403);
  const other = await piiOperator([{ role: 'competition_admin', competitionId: f.f.b }]);
  assert.equal((await apiRequest(f.summary, { headers: { cookie: other.cookie } })).status, 403);
  assert.equal((await apiRequest(`/api/admin/official-awards/persons/${f.personId}`, { headers: { cookie: other.cookie } })).status, 404);
  for (const role of ['temporary_admin', 'analytics_viewer', 'security_admin', 'supervisor', 'content_editor', 'club_admin']) {
    const denied = await piiOperator([{ role }]); assert.equal((await apiRequest(f.summary, { headers: { cookie: denied.cookie } })).status, 403, role);
  }
  await pool.query('UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1', [f.actor.id]);
  assert.equal((await apiRequest(f.summary, { headers: { cookie: f.actor.cookie } })).status, 403);
  await pool.query("UPDATE role_assignment SET revoked_at=null,expires_at=now()-interval '1 second' WHERE user_id=$1", [f.actor.id]);
  assert.equal((await apiRequest(f.summary, { headers: { cookie: f.actor.cookie } })).status, 403);
});

test('official reports HTTP: download parity, private errors, stale versions, audited failures and rate limit', async () => {
  const f = await officialReportHttpFixture(); const headers = { cookie: f.actor.cookie };
  for (const suffix of ['&page=0', '&pageSize=101', '&page=1&page=2', '&sort=awardYear', '&dimension=major', '&q=%00']) {
    assert.equal((await apiRequest(f.summary + suffix, { headers })).status, 400, suffix);
  }
  const report = await (await apiRequest(f.summary, { headers })).json();
  const download = f.summary.replace('/summary?', '/summary/export?') + `&expectedVersion=${report.datasetVersion}`;
  const csv = await apiRequest(download + '&format=csv', { headers }), xlsx = await apiRequest(download + '&format=xlsx', { headers });
  assert.equal(csv.status, 200, await csv.clone().text()); assert.equal(xlsx.status, 200); assertSecurity(csv, true); assertSecurity(xlsx, true);
  assert.equal(csv.headers.get('x-award-dataset-version'), report.datasetVersion);
  const c = XLSX.read(Buffer.from(await csv.arrayBuffer()), { type: 'buffer', raw: true }), x = XLSX.read(Buffer.from(await xlsx.arrayBuffer()), { type: 'buffer' });
  assert.deepEqual(XLSX.utils.sheet_to_json(c.Sheets[c.SheetNames[0]], { header: 1, defval: '' }), XLSX.utils.sheet_to_json(x.Sheets[x.SheetNames[0]], { header: 1, defval: '' }));
  const audit = (await pool.query("SELECT metadata_json FROM event_log WHERE metadata_json->>'requestId'=$1", [csv.headers.get('x-request-id')])).rows[0].metadata_json;
  assert.equal(audit.rowCount, 3); assert.equal(audit.outcome, 'allowed'); assert.ok(audit.grantIds.includes(f.actor.grantIds[0]));
  for (const format of ['csv', 'xlsx']) {
    const file = await apiRequest('/api/me/official-awards/export?format=' + format, { headers: { cookie: f.ownerCookie } });
    assert.equal(file.status, 200); assertSecurity(file, true);
    const workbook = XLSX.read(Buffer.from(await file.arrayBuffer()), { type: 'buffer', raw: true });
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1 });
    assert.equal(rows.length, 2); assert.ok(JSON.stringify(rows).includes("'=本人合成学生")); assert.ok(!JSON.stringify(rows).includes('队友机密'));
  }
  await pool.query("UPDATE official_award SET version=version+1,award_year=2025 WHERE id=$1", [f.awardId]);
  assert.equal((await apiRequest(download + '&format=csv', { headers })).status, 409);
  await pool.query("CREATE FUNCTION fail_http_report_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type LIKE 'official_awards.%' THEN RAISE EXCEPTION 'PRIVATE-REPORT-SYNTHETIC'; END IF; RETURN NEW; END $$");
  await pool.query('CREATE TRIGGER fail_http_report_audit BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION fail_http_report_audit()');
  try {
    for (const route of [f.summary, f.summary.replace('/summary?', '/summary/export?') + '&format=csv', '/api/me/official-awards/export?format=xlsx']) {
      const response = await apiRequest(route, { headers: { cookie: route.startsWith('/api/me') ? f.ownerCookie : f.actor.cookie } }); assert.equal(response.status, 503); assertSecurity(response, true); assert.ok(!(await response.text()).includes('PRIVATE-REPORT-SYNTHETIC'));
    }
  } finally { await pool.query('DROP TRIGGER fail_http_report_audit ON event_log'); await pool.query('DROP FUNCTION fail_http_report_audit()'); }
  const limitedActor = await piiOperator([{ role: 'competition_admin', competitionId: f.f.a }]);
  const route = f.summary.replace('/summary?', '/summary/export?') + '&format=csv';
  for (let i = 0; i < 10; i++) assert.equal((await apiRequest(route, { headers: { cookie: limitedActor.cookie } })).status, 200);
  const limited = await apiRequest(route, { headers: { cookie: limitedActor.cookie } }); assert.equal(limited.status, 429); assertSecurity(limited, true); assert.ok(limited.headers.get('retry-after'));
  assert.equal((await pool.query("SELECT metadata_json->>'outcome' AS outcome FROM event_log WHERE metadata_json->>'requestId'=$1", [limited.headers.get('x-request-id')])).rows[0].outcome, 'denied');
});



async function phaseOneLogin(email: string, password: string) {
  const jar = new Map<string, string>([["competition_csrf_token", csrf]]);
  const cookie = () => [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
  const update = (response: Response) => response.headers.getSetCookie().forEach(value => {
    const pair = value.split(";")[0], at = pair.indexOf("="); jar.set(pair.slice(0, at), pair.slice(at + 1));
  });
  const token = await request("/api/auth/csrf", { headers: { cookie: cookie() } }); update(token);
  const login = await request("/api/auth/callback/credentials", { method: "POST", headers: {
    origin, cookie: cookie(), "content-type": "application/x-www-form-urlencoded", "x-auth-return-redirect": "1",
  }, body: new URLSearchParams({ csrfToken: (await token.json()).csrfToken, email, password, callbackUrl: origin + "/me/profile" }) });
  assert.equal(login.status, 200); update(login);
  return cookie();
}

test("phase one: A/B real login cookies are revoked by password reset across normal, admin and export reads", async () => {
  const { hash } = await import("bcryptjs");
  const actor = await piiOperator([{ role: "super_admin" }]);
  const email = actor.id + "@example.invalid", password = "synthetic-phase-one-password-81";
  await pool.query('UPDATE "user" SET password_hash=$1 WHERE id=$2', [await hash(password, 10), actor.id]);
  const [a, b] = await Promise.all([phaseOneLogin(email, password), phaseOneLogin(email, password)]);
  assert.notEqual(a, b);
  for (const cookie of [a, b]) assert.equal((await request("/api/me/session", { headers: { cookie } })).status, 200);
  const resetCode = "817261", nextPassword = "synthetic-phase-one-new-password-82";
  await pool.query("INSERT INTO auth_verification_token(identifier,token,expires) VALUES($1,$2,now()+interval '5 minutes')", ["password-reset:" + email, createHmac("sha256", secret).update(resetCode).digest("hex")]);
  const reset = await request("/api/auth/reset-password", { method: "POST", headers: {
    origin, cookie: a, "x-csrf-token": csrf, "content-type": "application/json",
  }, body: JSON.stringify({ email, verificationCode: resetCode, password: nextPassword, confirmPassword: nextPassword }) });
  assert.equal(reset.status, 200, await reset.clone().text());
  for (const cookie of [a, b]) for (const route of ["/api/me/session", "/api/me/profile", "/api/admin/analytics", "/api/admin/applications/export?competitionId=" + randomUUID()]) {
    const result = await request(route, { headers: { cookie } }); assert.equal(result.status, 401, route); assertSecurity(result, true);
  }
  const oldPassword = await phaseOneLogin(email, password);
  assert.equal((await request("/api/me/session", { headers: { cookie: oldPassword } })).status, 401);
  const fresh = await phaseOneLogin(email, nextPassword);
  assert.equal((await request("/api/me/session", { headers: { cookie: fresh } })).status, 200);
  const changed = (await pool.query('SELECT session_version FROM "user" WHERE id=$1', [actor.id])).rows[0];
  assert.equal(changed.session_version, 1);
});

test("phase one: registration and optional profile student numbers enforce nine ASCII alphanumerics", async () => {
  const invalid = ["12345678", "1234567890", "1234 6789", " 123456789", "123456789 ", "12345678!", "１２３４５６７８９", "123456789\n"];
  for (const [index, studentId] of [...invalid, "123456789", "AbCdEfGhJ", "Ab123xy09"].entries()) {
    const valid = index >= invalid.length;
    const headers = { origin, cookie: studentCookie, "x-csrf-token": csrf, "content-type": "application/json", "x-forwarded-for": `127.0.1.${index + 1}` };
    const profile = await request("/api/me/profile", { method: "PUT", headers, body: JSON.stringify({ studentNo: studentId }) });
    assert.equal(profile.status, valid ? 200 : 400, JSON.stringify(studentId));
    // Each signup has an independent fixture IP and email, and no real email is sent.
    const email = randomUUID() + "@example.invalid", code = "739104";
    await pool.query("INSERT INTO auth_verification_token(identifier,token,expires) VALUES($1,$2,now()+interval '5 minutes')", ["signup-email-code:" + email, createHmac("sha256", secret).update(code).digest("hex")]);
    const signup = await request("/api/auth/register", { method: "POST", headers: { ...headers, cookie: `competition_csrf_token=${csrf}` }, body: JSON.stringify({
      name: "合成注册学生", email, password: "synthetic-signup-92", verificationCode: code, studentId: valid ? ["987654321", "ABCdefGHJ", "12ab34CD5"][index - invalid.length] : studentId,
      college: "合成学院", className: "合成班级", grade: "2026",
    }) });
    if (valid) assert.equal(signup.status, 201, await signup.text());
    else assert.equal(signup.status, 400, await signup.text());
  }
  for (const body of [{ college: "可选学号学院" }, { studentNo: "" }]) {
    assert.equal((await request("/api/me/profile", { method: "PUT", headers: { origin, cookie: studentCookie, "x-csrf-token": csrf, "content-type": "application/json" }, body: JSON.stringify(body) })).status, 200);
  }
});

test("phase one: notice navigation and prefetch stay read-only; explicit read POST remains CSRF protected", async () => {
  const notice = randomUUID();
  await pool.query("INSERT INTO competition_notice(id,title,content,status,delivery_scope,published_at) VALUES($1,'合成通知','合成正文','published','global',now())", [notice]);
  for (const extra of [{ purpose: "prefetch" }, { "sec-fetch-site": "cross-site" }, {}] as Record<string, string>[]) {
    const response = await request(`/api/notices/${notice}/open`, { headers: { cookie: studentCookie, ...extra } });
    assert.equal(response.status, 307); assert.equal(new URL(response.headers.get("location")!).pathname, "/notifications");
  }
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM notice_read_state WHERE notice_id=$1", [notice])).rows[0].n, 0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM event_log WHERE target_id=$1", [notice])).rows[0].n, 0);
  const blocked = await request("/api/me/notices/read", { method: "POST", headers: { origin: "https://cross-site.invalid", cookie: studentCookie, "content-type": "application/json" }, body: JSON.stringify({ noticeIds: [notice] }) });
  assert.equal(blocked.status, 403);
  const written = await request("/api/me/notices/read", { method: "POST", headers: { origin, cookie: studentCookie, "x-csrf-token": csrf, "content-type": "application/json" }, body: JSON.stringify({ noticeIds: [notice] }) });
  assert.equal(written.status, 200);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM notice_read_state WHERE notice_id=$1 AND user_id=$2", [notice, studentId])).rows[0].n, 1);
});

test("phase one: explicit notice clicks require CSRF, stay separate from GET and feed analytics", async () => {
  const competition = randomUUID(), notice = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,status,summary,department) VALUES($1,$2,'点击合成赛事','合成','registration_open','合成','合成')", [competition, competition]);
  await pool.query("INSERT INTO competition_notice(id,competition_id,title,content,status,delivery_scope,published_at) VALUES($1,$2,'点击合成通知','合成正文','published','competition',now())", [notice, competition]);
  const clickPath = `/api/notices/${notice}/open`;
  const headers = { origin, cookie: studentCookie, "x-csrf-token": csrf };
  for (const extra of [{ purpose: "prefetch" }, { "sec-fetch-site": "cross-site" }, {}] as Record<string, string>[]) {
    const response = await request(clickPath, { headers: { cookie: studentCookie, ...extra } });
    assert.equal(response.status, 307);
    assert.equal(new URL(response.headers.get("location")!).pathname, `/competitions/${competition}`);
  }
  for (const deniedHeaders of [
    { ...headers, origin: "https://cross-site.invalid" },
    { origin, cookie: studentCookie },
  ]) assert.equal((await request(clickPath, { method: "POST", headers: deniedHeaders })).status, 403);
  assert.equal((await request(clickPath, { method: "POST", headers, body: "{}" })).status, 400);
  for (const condition of ["status='draft'", "status='withdrawn'", "status='published', expires_at=now()-interval '1 second'", "expires_at=null, competition_id=null"]) {
    await pool.query(`UPDATE competition_notice SET ${condition} WHERE id=$1`, [notice]);
    assert.equal((await request(clickPath, { method: "POST", headers })).status, 404);
  }
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM event_log WHERE target_id=$1", [notice])).rows[0].n, 0);
  await pool.query("UPDATE competition_notice SET competition_id=$2 WHERE id=$1", [notice, competition]);
  const clicked = await request(clickPath, { method: "POST", headers });
  assert.equal(clicked.status, 200);
  assert.match(clicked.headers.get("cache-control") ?? "", /private.*no-store/);
  const events = (await pool.query("SELECT event_type,target_type,user_id,metadata_json AS metadata FROM event_log WHERE target_id=$1", [notice])).rows;
  assert.equal(events.length, 1);
  assert.equal(events[0].event_type, "click_notification_competition");
  assert.equal(events[0].target_type, "notice");
  assert.equal(events[0].user_id, studentId);
  assert.deepEqual(events[0].metadata, { competitionId: competition });
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM notice_read_state WHERE notice_id=$1", [notice])).rows[0].n, 0);
  const analytics = await request("/api/admin/analytics", { headers: { cookie: adminCookie } });
  assert.equal(analytics.status, 200);
  assert.ok((await analytics.json()).notifications.estimatedClicks >= 1);
  if (webDirectory) assert.equal((await fetch(previewOrigin + clickPath, { method: "POST", headers: { origin: previewOrigin } })).status, 404);
});

test("registration JSON writes reject declared and chunked overflow without changing business state", async () => {
  const fixture = await registrationPIIFixture();
  const number = fixture.number(fixture.a);
  await pool.query("UPDATE registration SET status='rejected' WHERE registration_no=$1", [number]);
  const ownerCookie = `${cookieName}=${await encode({ token: { uid: fixture.owner, sessionVersion: 0 }, secret, salt: cookieName })}; competition_csrf_token=${csrf}`;
  const personal = await apiRequest("/api/me/applications", { headers: { cookie: ownerCookie } });
  assert.equal(personal.status, 200); assertSecurity(personal, true);
  const publicSession = (await personal.json()).sessionUser;
  assert.equal(publicSession.id, fixture.owner);
  for (const key of ["registrationGrants", "sessionVersion", "sessionExpiresAt"]) assert.equal(Object.hasOwn(publicSession, key), false, key);
  assert.ok(Object.keys(publicSession).every(key => ["id", "name", "email", "role", "roles", "scopedCompetitionIds", "scopedClubSlugs", "source"].includes(key)));
  const operator = await piiOperator([{ role: "super_admin" }]);
  const routes = [
    { path: "/api/applications", method: "POST", cookie: ownerCookie },
    { path: `/api/applications/${number}`, method: "PUT", cookie: ownerCookie },
    { path: `/api/applications/${number}/withdraw`, method: "POST", cookie: ownerCookie },
    { path: `/api/admin/applications/${number}/review`, method: "POST", cookie: operator.cookie },
    { path: "/api/admin/applications", method: "POST", cookie: operator.cookie },
  ];
  const snapshot = async () => (await pool.query("SELECT (SELECT count(*) FROM registration)::int AS registrations, (SELECT count(*) FROM registration_revision)::int AS revisions, (SELECT count(*) FROM registration_audit_log)::int AS audits, (SELECT status FROM registration WHERE registration_no=$1) AS status", [number])).rows[0];
  const before = await snapshot();
  for (const route of routes) {
    const headers = { origin, cookie: route.cookie, "x-csrf-token": csrf, "content-type": "application/json" };
    const denied = await apiRequest(route.path, { method: route.method, headers: { ...headers, cookie: `competition_csrf_token=${csrf}` }, body: " ".repeat(1024 * 1024 + 1) });
    assert.equal(denied.status, 401, route.path); assertSecurity(denied, true);
    const declared = await apiRequest(route.path, { method: route.method, headers, body: " ".repeat(1024 * 1024 + 1) });
    assert.equal(declared.status, 413, route.path + ": " + await declared.clone().text()); assertSecurity(declared, true);
    assert.equal((await declared.json()).code, "BODY_LIMIT");
    const stream = new ReadableStream({ start(controller) { for (let i = 0; i < 17; i++) controller.enqueue(new Uint8Array(65536).fill(32)); controller.close(); } });
    const chunked = await apiRequest(route.path, { method: route.method, headers, body: stream, duplex: "half" } as RequestInit);
    assert.equal(chunked.status, 413, route.path + ": " + await chunked.clone().text()); assertSecurity(chunked, true);
    assert.equal((await chunked.json()).code, "BODY_LIMIT");
  }
  assert.deepEqual(await snapshot(), before);
  const withdrawn = await apiRequest(`/api/applications/${number}/withdraw`, { method: "POST", headers: { origin, cookie: ownerCookie, "x-csrf-token": csrf, "content-type": "application/json" }, body: "{" });
  assert.equal(withdrawn.status, 200, await withdrawn.clone().text()); assertSecurity(withdrawn, true);
  assert.equal((await snapshot()).status, "withdrawn");
});

test("phase one: legacy and command question POSTs reject chunked/declared oversized bodies and retain valid writes", async () => {
  const competitionId = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,status,summary,department) VALUES($1,$2,'边界问答','合成','registration_open','合成','合成')", [competitionId, competitionId]);
  const payload = { competitionId, title: "合成边界问题", body: "合成问答正文至少十个字符。" };
  const headers = { origin, cookie: studentCookie, "x-csrf-token": csrf, "content-type": "application/json" };
  for (const route of ["/api/questions", "/api/questions/commands"]) {
    assert.equal((await apiRequest(route, { method: "POST", headers: { ...headers, cookie: `competition_csrf_token=${csrf}` }, body: "x".repeat(300000) })).status, 401);
    assert.equal((await apiRequest(route, { method: "POST", headers, body: "x".repeat(300000) })).status, 413);
    const stream = new ReadableStream({ start(controller) { for (let i = 0; i < 5; i++) controller.enqueue(new Uint8Array(65536)); controller.close(); } });
    const chunked = await apiRequest(route, { method: "POST", headers, body: stream, duplex: "half" } as RequestInit);
    assert.equal(chunked.status, 413);
    assert.equal((await apiRequest(route, { method: "POST", headers, body: "{" })).status, 400);
    assert.equal((await apiRequest(route, { method: "POST", headers, body: new Uint8Array([0xff]) })).status, 400);
    const created = await apiRequest(route, { method: "POST", headers, body: JSON.stringify({ ...payload, operation: route.endsWith("commands") ? "ask" : "deleteQuestion" }) });
    assert.equal(created.status, 201, await created.clone().text());
    assert.ok((await created.json())[route.endsWith("commands") ? "result" : "question"].id);
  }
});

for (const change of ["revoke", "disable", "version", "store", "expiry"] as const) {
  test(`phase one: active SSE closes after ${change} and emits no later access events`, async () => {
    const actor = await piiOperator([{ role: "security_admin" }]);
    let cookie = actor.cookie;
    if (change === "expiry") cookie = `${cookieName}=${await encode({ token: { uid: actor.id }, secret, salt: cookieName, maxAge: 2 })}`;
    const stop = new AbortController();
    const response = await request("/api/admin/security/situation/live", { headers: { cookie }, signal: stop.signal });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    let text = "";
    try {
      while (!text.includes(": heartbeat")) { const item = await reader.read(); assert.equal(item.done, false); text += new TextDecoder().decode(item.value); }
      if (change === "revoke") await pool.query("UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1", [actor.id]);
      if (change === "disable") await pool.query('UPDATE "user" SET status=\'disabled\' WHERE id=$1', [actor.id]);
      if (change === "version") await pool.query('UPDATE "user" SET session_version=session_version+1 WHERE id=$1', [actor.id]);
      if (change === "store") await pool.query("ALTER TABLE role_assignment RENAME TO phase_one_unavailable_grants");
      const marker = "/phase-one-revoked-" + randomUUID();
      await pool.query("INSERT INTO access_log(ip,path,method) VALUES('127.0.0.1',$1,'GET')", [marker]);
      let tail = "";
      await Promise.race([
        (async () => { for (;;) { const item = await reader.read(); if (item.done) break; tail += new TextDecoder().decode(item.value); } })(),
        delay(6500, undefined, { signal: stop.signal }).then(() => { throw new Error("SSE did not close after authorization change"); }),
      ]);
      assert.ok(!tail.includes(marker)); assert.ok(!tail.includes("detail:"));
    } finally {
      stop.abort(); await reader.cancel().catch(() => undefined);
      if (change === "store") await pool.query("ALTER TABLE phase_one_unavailable_grants RENAME TO role_assignment");
    }
  });
}

test("phase one: SSE connection caps release slots on cancellation", async () => {
  const actor = await piiOperator([{ role: "security_admin" }]);
  const controllers = [new AbortController(), new AbortController()];
  const open = await Promise.all(controllers.map(controller => request("/api/admin/security/situation/live", { headers: { cookie: actor.cookie }, signal: controller.signal })));
  try {
    assert.ok(open.every(response => response.status === 200));
    assert.equal((await request("/api/admin/security/situation/live", { headers: { cookie: actor.cookie } })).status, 429);
    controllers[0].abort(); await open[0].body?.cancel().catch(() => undefined); await delay(100);
    const fresh = await request("/api/admin/security/situation/live", { headers: { cookie: actor.cookie } });
    assert.equal(fresh.status, 200); await fresh.body?.cancel();
  } finally { controllers.forEach(controller => controller.abort()); await Promise.all(open.map(response => response.body?.cancel().catch(() => undefined))); }
});

test("phase one: analytics scopes do not inherit global access from a separate security role and concurrent timeouts fail closed", async () => {
  const f = await registrationPIIFixture();
  const actor = await piiOperator([{ role: "competition_admin", competitionId: f.a }, { role: "security_admin" }]);
  const call = () => apiRequest("/api/admin/analytics", { headers: { cookie: actor.cookie } });
  const response = await call(); assert.equal(response.status, 200, await response.clone().text()); assertSecurity(response, true);
  const data = await response.json();
  assert.equal(data.scope, "competition_scoped");
  assert.ok(data.competitions.ranking.every((row: { competitionId: string }) => row.competitionId === f.a));
  assert.deepEqual(data.users.highIntentUsers, []); assert.ok(!JSON.stringify(data).includes(f.marker));
  const lock = await pool.connect();
  try {
    await lock.query("BEGIN"); await lock.query("LOCK competition IN ACCESS EXCLUSIVE MODE");
    const results = await Promise.all(Array.from({ length: 6 }, call));
    assert.ok(results.every(result => result.status === 503));
    for (const result of results) { assertSecurity(result, true); assert.ok(!/SELECT|registration|password|PII-/.test(await result.text())); }
  } finally { await lock.query("ROLLBACK"); lock.release(); }
  await pool.query("UPDATE role_assignment SET revoked_at=now() WHERE user_id=$1 AND role='competition_admin'", [actor.id]);
  assert.equal((await call()).status, 403);
});


const teamStudentNo = (index: number) => "20261200" + index;
async function teamHttpFixture(competitionId = teamCompetitionId) {
  const { hash } = await import("bcryptjs");
  const messaging = competitionId === messagingCompetitionId;
  const password = messaging ? randomUUID() : "synthetic-team-flow-49";
  const passwordHash = await hash(password, 10);
  const competition = { title: "合成组队挑战赛", category: "数学", department: "测试学院" };
  await pool.query(`INSERT INTO competition(id,slug,title,category,summary,department,status,registration_mode,max_team_size,search_text)
    VALUES($1,$2,$3,$4,'组队测试',$5,'registration_open','team',3,$6)`,
    [competitionId, competitionId, competition.title, competition.category, competition.department, makeSearchProjection(competition)]);
  for (const [i, role] of ["captain", "member", "reviewer"].entries()) {
    const id = randomUUID();
    await pool.query(`INSERT INTO "user"(id,name,email,password_hash,student_no,college,major,grade,phone)
      VALUES($1,$2,$3,$4,$5,'合成学院','数学','2026',$6)`,
      [id, ["合成队长", "合成队员", "合成审核员"][i], (messaging ? "messaging-" : "team-") + role + "@example.invalid", passwordHash, teamStudentNo(messaging ? i + 4 : i), "1380000100" + i]);
    if (messaging && role !== "reviewer") await pool.query('UPDATE "user" SET email_verified=now() WHERE id=$1', [id]);
    if (role === "reviewer") await pool.query(
      "INSERT INTO role_assignment(user_id, role, scope_type, competition_id) VALUES($1,'competition_admin','competition',$2)", [id, competitionId]);
  }
  return password;
}

if (process.env.TEST_OFFICIAL_AWARDS_BROWSER_FIXTURE) test("official awards browser verification fixture", async () => {
  if (!browserDoneFile || !webDirectory || !storageRoot) throw new Error("Use the paired disposable browser harness");
  const competitionId = randomUUID();
  const password = await teamHttpFixture(competitionId);
  const form = (await pool.query("INSERT INTO registration_form(competition_id) VALUES ($1) RETURNING id", [competitionId])).rows[0].id;
  const version = (await pool.query("INSERT INTO registration_form_version(form_id,version_no) VALUES ($1,1) RETURNING id", [form])).rows[0].id;
  for (const [index, college] of ["合成甲学院", "合成乙学院"].entries()) {
    const email = index ? "team-member@example.invalid" : "team-captain@example.invalid";
    const userId = (await pool.query('SELECT id FROM "user" WHERE email=$1', [email])).rows[0].id;
    const applicant = { userId, name: "合成队长", studentNo: teamStudentNo(index), college, major: "数学", grade: "2026" };
    await pool.query(`INSERT INTO registration(registration_no,competition_id,form_version_id,applicant_user_id,apply_mode,status,payload_json,applicant_snapshot_json,revision_no,submitted_at)
      VALUES ($1,$2,$3,$4,'team','submitted',$5,$6,1,now())`, ["AWARD" + index, competitionId, version, userId, { selectedSubTrack: "合成赛道" }, applicant]);
  }
  await pool.query(`INSERT INTO registration_revision(registration_id,revision_no,action_type,payload_snapshot_json,applicant_snapshot_json,form_version_id)
    SELECT id,1,'submit',payload_json,applicant_snapshot_json,form_version_id FROM registration WHERE competition_id=$1`, [competitionId]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["请选第二张表"]]), "说明");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ["姓名", "组号", "学院", "指导老师"], ["合成成员甲", "G1", "合成甲学院", "合成导师甲;合成导师乙"], ["合成成员乙", "", "合成乙学院", ""],
  ]), "合成名单");
  const xlsxPath = path.join(storageRoot, "synthetic.xlsx");
  await writeFile(xlsxPath, XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
  await writeFile(process.env.TEST_OFFICIAL_AWARDS_BROWSER_FIXTURE!, JSON.stringify({
    origin, competitionId, xlsxPath, captain: "team-captain@example.invalid", password,
    admin: "browser-admin@example.invalid", adminPassword: "synthetic-browser-password-99",
  }), { flag: "wx", mode: 0o600 });
});

if (process.env.TEST_TEAM_BROWSER_FIXTURE) test("team browser verification fixture", async () => {
  if (!browserDoneFile || !webDirectory) throw new Error("Use the paired disposable browser harness");
  const password = await teamHttpFixture();
  await writeFile(process.env.TEST_TEAM_BROWSER_FIXTURE!, JSON.stringify({
    origin, competitionId: teamCompetitionId, individualCompetitionId: browserIndividualCompetitionId, password, captainStudentNo: teamStudentNo(0),
    captain: "team-captain@example.invalid", member: "team-member@example.invalid", reviewer: "team-reviewer@example.invalid",
  }), { flag: "wx", mode: 0o600 });
});

test("team HTTP: captain approval, private inbox and immutable registration through export", async () => {
  const password = await teamHttpFixture();
  const captain = await phaseOneLogin("team-captain@example.invalid", password);
  const member = await phaseOneLogin("team-member@example.invalid", password);
  const reviewer = await phaseOneLogin("team-reviewer@example.invalid", password);
  const read = (route: string, cookie = "") => request(route, { headers: { cookie } });
  const command = (route: string, cookie: string, body: unknown, key: string = randomUUID(), method = "POST") =>
    request(route, { method, headers: { cookie, origin, "x-csrf-token": csrf, "content-type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify(body) });
  async function result(response: Response, expected = 200) {
    assert.equal(response.status, expected, await response.clone().text());
    assertSecurity(response, true);
    return response.json();
  }
  assert.equal((await read("/api/me/team-notifications")).status, 401);
  const detailUrl = "/api/competitions/" + teamCompetitionId;
  if (webDirectory) assert.equal((await read(detailUrl, captain)).status, 404);
  const teamRegistration = async () =>
    (await result(await apiRequest(detailUrl, { headers: { cookie: captain } }))).competition.teamRegistration;
  assert.equal(await teamRegistration(), "manual");
  for (const change of ["registration_start_at=now()+interval '1 hour'", "registration_start_at=null, registration_end_at=now()", "registration_end_at=null, status='previous_recording'"]) {
    await pool.query("UPDATE competition SET " + change + " WHERE id=$1", [teamCompetitionId]);
    assert.equal(await teamRegistration(), "manual");
  }
  await pool.query("UPDATE competition SET status='registration_open' WHERE id=$1", [teamCompetitionId]);
  const registrationDraft = { statement: "报名专用说明", advisors: [{ name: "合成导师", college: "测试学院", major: "数学", phone: "13800001111", email: "advisor@example.invalid" }] };
  const create = { competitionId: teamCompetitionId, registrationDraft, name: "星河队", description: "数学", recruitmentText: "邀请同学组队", capacity: 3 };
  const key = randomUUID();
  await result(await command("/api/teams", captain, { ...create, description: "超".repeat(22_000) }), 422);
  const team = await result(await command("/api/teams", captain, create, key));
  assert.deepEqual(await result(await command("/api/teams", captain, create, key)), team);
  await result(await command("/api/teams", captain, { ...create, capacity: 2 }, key), 409);
  const route = "/api/teams/" + team.teamId;
  await result(await command(route + "/applications", member, { expectedVersion: team.teamVersion, message: "超".repeat(6000) }), 422);
  const application = await result(await command(route + "/applications", member, { expectedVersion: team.teamVersion, message: "合成申请说明" }));
  const overview = await result(await read("/api/me/teams?view=overview", captain));
  assert.deepEqual(Object.keys(overview).sort(), ["enabled", "profileComplete", "teams"]);
  assert.equal((await result(await read("/api/me/teams", captain))).leaderApplications[0].id, application.applicationId);
  for (const cookie of [captain, member, ""]) {
    const card = (await result(await read("/api/teams?competitionId=" + teamCompetitionId, cookie))).items[0];
    assert.equal(card.isCaptain, cookie === captain);
    assert.equal(card.effectiveCapacity, 3);
    assert.equal(Object.hasOwn(card, "captainUserId"), false);
  }
  const publicDetail = await result(await read(route));
  assert.deepEqual(publicDetail.members, []);
  assert.deepEqual(publicDetail.applications, []);
  assert.deepEqual(publicDetail.logs, []);
  assert.doesNotMatch(JSON.stringify(publicDetail), /合成申请说明|合成队员|@example|1380000/);
  const reviewRoute = "/api/admin/team-applications/" + application.applicationId + "/review";
  const leaderRoute = "/api/team-applications/" + application.applicationId + "/leader-review";
  const approve = { action: "approve", expectedVersion: application.version };
  await result(await command(leaderRoute, member, approve), 403);
  await result(await command(leaderRoute, reviewer, approve), 403);
  assert.ok([403, 404].includes((await command(reviewRoute, reviewer, approve)).status));
  assert.ok([403, 404].includes((await read("/api/admin/team-applications", reviewer)).status));
  const captainDetail = await result(await read(route, captain));
  assert.deepEqual(captainDetail.registrationDraft, registrationDraft);
  assert.deepEqual(captainDetail.logs, []);
  for (const cookie of ["", reviewer, member]) {
    const detail = await result(await read(route, cookie));
    assert.doesNotMatch(JSON.stringify(detail), /registrationDraft|报名专用说明|合成导师|advisor@/);
    assert.equal(detail.members.length, 0);
    if (cookie !== member) assert.deepEqual([detail.applications, detail.logs], [[], []]);
  }
  await result(await command(leaderRoute, captain, { action: "reject", expectedVersion: application.version }), 422);
  // A failed inbox write cannot undo a committed approval. Retry readers may race the worker.
  await pool.query("ALTER TABLE team_notification ADD CONSTRAINT synthetic_inbox_unavailable CHECK (event_type <> 'team.application.approved') NOT VALID");
  const final = await result(await command(leaderRoute, captain, approve));
  assert.equal(final.status, "approved");
  for (const [role, cookie] of [["leader", captain], ["applicant", member]]) {
    const detail = await result(await read(route, cookie));
    assert.deepEqual([detail.applications, detail.logs], [[], []]);
    assert.equal((await result(await read("/api/me/team-applications?role=" + role + "&status=approved", cookie))).total, 0);
  }
  assert.equal((await result(await read(route + "/applications", captain))).total, 0);
  assert.equal((await result(await read(route, captain))).team.memberCount, 2);
  assert.equal((await result(await read(route, member))).registrationDraft, undefined);
  try {
    await result(await read("/api/me/team-notifications", member), 503);
    const pending = await pool.query(`SELECT delivered_at FROM team_notification_outbox
      WHERE application_id=$1 AND event_type='team.application.approved' AND user_id=(SELECT id FROM "user" WHERE email=$2)`,
      [application.applicationId, "team-member@example.invalid"]);
    assert.deepEqual(pending.rows, [{ delivered_at: null }]);
  } finally {
    await pool.query("ALTER TABLE team_notification DROP CONSTRAINT synthetic_inbox_unavailable");
  }
  await Promise.all(Array.from({ length: 4 }, async () => result(await read("/api/me/team-notifications", member))));
  const notices = (await result(await read("/api/me/team-notifications", member))).items;
  assert.equal(notices.filter((item: { status: string }) => item.status === "approved").length, 1);
  const notice = notices.find((item: {status:string}) => item.status === "approved");
  assert.ok(notice);
  await result(await command("/api/me/team-notifications/read", captain, { ids: [notice.id] }));
  assert.equal((await pool.query("SELECT read_at FROM team_notification WHERE id=$1", [notice.id])).rows[0].read_at, null);
  await result(await command("/api/me/team-notifications/read", member, { ids: [notice.id] }));
  assert.ok((await pool.query("SELECT read_at FROM team_notification WHERE id=$1", [notice.id])).rows[0].read_at);
  assert.deepEqual((await result(await read("/api/me/team-notifications", member))).items, []);
  const submit = { competitionId: teamCompetitionId, mode: "team", teamId: team.teamId, expectedTeamVersion: final.teamVersion, ...captainDetail.registrationDraft };
  await result(await command("/api/applications", member, submit), 403);
  await result(await command("/api/applications", captain, { ...submit, teamMembers: [] }), 400);
  const submitted = await result(await command("/api/applications", captain, submit), 201);
  const registration = submitted.application.id;
  assert.equal((await result(await read(route, captain))).team.status, "frozen");
  assert.equal((await result(await read("/api/teams?competitionId=" + teamCompetitionId))).total, 0);
  assert.equal((await pool.query("SELECT registration_draft_ciphertext FROM competition_team WHERE id=$1", [team.teamId])).rows[0].registration_draft_ciphertext, null);
  await result(await command(route + "/leave", member, { expectedVersion: final.teamVersion + 1 }), 409);
  const review = "/api/admin/applications/" + registration + "/review";
  await result(await command(review, reviewer, { action: "reject", comment: "补充说明" }));
  await pool.query('UPDATE "user" SET name=$1 WHERE email=$2', ["后来改名", "team-member@example.invalid"]);
  const resubmit = { teamId: team.teamId, expectedTeamVersion: final.teamVersion, statement: "已补充说明" };
  const retryKey = randomUUID();
  await result(await command("/api/applications/" + registration, captain, resubmit, retryKey, "PUT"));
  await result(await command("/api/applications/" + registration, captain, resubmit, retryKey, "PUT"));
  await result(await command(review, reviewer, { action: "approve", comment: "报名通过" }));
  const snapshots = await pool.query(`SELECT v.team_snapshot_json FROM registration_revision v JOIN registration r ON r.id=v.registration_id
    WHERE r.registration_no=$1 ORDER BY v.revision_no`, [registration]);
  assert.equal(snapshots.rowCount, 2);
  for (const row of snapshots.rows) assert.deepEqual(row.team_snapshot_json.map((m: {name:string}) => m.name), ["合成队长", "合成队员"]);
  for (const format of ["csv", "xlsx"]) {
    const response = await read("/api/admin/applications/export?competitionId=" + teamCompetitionId + "&format=" + format, reviewer);
    assert.equal(response.status, 200);
    const body = format === "csv" ? await response.text() :
      XLSX.utils.sheet_to_csv(XLSX.read(Buffer.from(await response.arrayBuffer()), { type: "buffer" }).Sheets["报名名单"]);
    assert.match(body, /合成队员/);
    assert.doesNotMatch(body, /后来改名|memberIdentityRef|membershipId/);
  }
});

const messagePath = "/api/me/messages";
function postMessaging(route: string, cookie: string, body: unknown, key: string = randomUUID()) {
  return request(route, { method: "POST", headers: { cookie, origin, "x-csrf-token": csrf, "content-type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(body) });
}

async function messagingResult(response: Response, expected = 200) {
  assertSecurity(response, true);
  const body = await response.json();
  assert.equal(response.status, expected, `${new URL(response.url).pathname} returned ${response.status} (${body.code ?? "unknown"})`);
  return body;
}

async function messagingFixture() {
  const password = await teamHttpFixture(messagingCompetitionId);
  const captain = "messaging-captain@example.invalid", member = "messaging-member@example.invalid", reviewer = "messaging-reviewer@example.invalid";
  const admin = "messaging-admin@example.invalid";
  // Administrators provisioned by the platform can be active without a signup verification timestamp.
  const rows = await pool.query(`INSERT INTO "user" (name,email,password_hash)
    SELECT '合成私信管理员', $1, password_hash FROM "user" WHERE email=$2 RETURNING id`, [admin, captain]);
  await pool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES ($1,'super_admin','global')", [rows.rows[0].id]);
  const leader = await phaseOneLogin(captain, password);
  const team = await messagingResult(await postMessaging("/api/teams", leader, {
    competitionId: messagingCompetitionId, name: "合成私聊队", description: "合成队伍简介", recruitmentText: "合成招募", capacity: 3,
  }));
  return { leader, team, accounts: { captain, member, reviewer, admin, password } };
}

if (process.env.TEST_MESSAGING_BROWSER_FIXTURE) test("messaging browser verification fixture", async () => {
  if (!browserDoneFile || !webDirectory || messagingMode !== "enabled") throw new Error("Use the paired disposable messaging harness");
  const { accounts, team } = await messagingFixture();
  await writeFile(process.env.TEST_MESSAGING_BROWSER_FIXTURE!, JSON.stringify({
    origin, teamId: team.teamId, competitionId: messagingCompetitionId, ...accounts,
  }), { flag: "wx", mode: 0o600 });
});

test("messaging HTTP: team contacts and scoped personal messages", async () => {
  const { leader, team, accounts } = await messagingFixture();
  const member = await phaseOneLogin(accounts.member, accounts.password);
  const source = { kind: "team", id: team.teamId };
  const get = (path: string, cookie: string) => request(messagePath + path, { headers: { cookie } });
  const post = (path: string, cookie: string, body: unknown, key?: string) => postMessaging(messagePath + path, cookie, body, key);
  const ok = async (response: Promise<Response>) => messagingResult(await response);
  const denied = async (response: Promise<Response>) => {
    const reply = await response;
    assert.ok([403, 404].includes(reply.status), `expected access denial, got ${reply.status}`);
    assertSecurity(reply, true);
  };
  const flags = await ok(get("/unread", member));
  assert.equal(flags.enabled, messagingMode !== "off");
  assert.equal(flags.readOnly, messagingMode === "read-only");
  assert.equal(flags.canContactUsers, false);
  const admin = await phaseOneLogin(accounts.admin, accounts.password);
  const current = (await ok(request("/api/me/session", { headers: { cookie: leader } }))).user.id;
  const personal = { kind: "admin", id: current };
  const site = { kind: "site", id: current };
  const directory = () => apiRequest("/api/profiles/site-team").then(reply => reply.json());
  await pool.query("INSERT INTO site_team_member(member_key,user_id,accepts_messages) VALUES ('test-host',$1,true)", [current]);
  assert.deepEqual(await directory(), { members: [{ key: "test-host", userId: current, acceptsMessages: messagingMode === "enabled" }] });
  const foreign = await registrationPIIFixture();
  const otherRegistration = { kind: "registration", id: foreign.number(foreign.a) };
  if (messagingMode !== "enabled") {
    const expected = messagingMode === "off" ? 404 : 409;
    await messagingResult(await get("/threads", member), messagingMode === "off" ? 404 : 200);
    await messagingResult(await post("/send", member, { source, text: "禁止写入" }), expected);
    for (const target of [personal, otherRegistration, site]) {
      await messagingResult(await post("/send", admin, { source: target, text: "管理员禁止写入" }), expected);
    }
    await messagingResult(await post("/preferences", leader, { teamId: team.teamId, acceptsMessages: false }), expected);
    assert.equal((await pool.query("SELECT 1 FROM messaging_thread LIMIT 1")).rowCount, 0);
    const untouched = await ok(request("/api/teams/" + team.teamId, { headers: { cookie: leader } }));
    assert.equal(untouched.team.memberCount, 1);
    assert.deepEqual(untouched.applications, []);
    await ok(postMessaging("/api/teams/" + team.teamId + "/applications", member, { expectedVersion: team.teamVersion, message: "关停时仍能入队申请" }));
    return;
  }

  const reviewer = await phaseOneLogin(accounts.reviewer, accounts.password);
  assert.equal((await ok(get("/unread", admin))).canContactUsers, true);
  assert.equal((await ok(post("/resolve", admin, { source: otherRegistration }))).thread.canSend, true);
  // A registration identifies only its own applicant. Unsolicited contact and team inquiries still require verified email.
  await denied(post("/resolve", admin, { source: { kind: "admin", id: foreign.owner } }));
  assert.equal((await ok(post("/resolve", reviewer, { source }))).thread.canSend, false);
  for (const status of ["pending_verification", "disabled"]) {
    await pool.query('UPDATE "user" SET status=$1 WHERE id=$2', [status, foreign.owner]);
    await denied(post("/resolve", admin, { source: otherRegistration }));
  }
  await pool.query('UPDATE "user" SET status=\'active\' WHERE id=$1', [foreign.owner]);
  await messagingResult(await get("/threads", ""), 401);
  if (webDirectory) assert.equal((await fetch(previewOrigin + messagePath + "/threads", { headers: { cookie: member } })).status, 404);
  await denied(request(messagePath + "/send", { method: "POST", headers: { origin, cookie: member, "content-type": "application/json" },
    body: JSON.stringify({ source, text: "不能跳过同源校验" }) }));
  await messagingResult(await request(messagePath + "/send", { method: "POST",
    headers: { origin, cookie: member, "x-csrf-token": csrf, "content-type": "application/json" },
    body: JSON.stringify({ source, text: "缺少幂等键" }) }), 422);
  await messagingResult(await request(messagePath + "/threads", { headers: { cookie: member, "x-messaging-user-id": current } }), 409);
  await denied(post("/resolve", member, { source: personal }));
  await denied(post("/send", reviewer, { source: personal, text: "没有全站权限" }));
  await denied(post("/preferences", member, { teamId: team.teamId, acceptsMessages: false }));
  await ok(post("/preferences", leader, { teamId: team.teamId, acceptsMessages: false }));
  await messagingResult(await post("/send", member, { source, text: "禁止新咨询" }), 409);
  await ok(post("/preferences", leader, { teamId: team.teamId, acceptsMessages: true }));
  assert.equal((await ok(post("/resolve", member, { source }))).thread.id, null);
  assert.deepEqual((await ok(get("/threads", leader))).items, []);
  await messagingResult(await post("/send", member, { source, text: "超".repeat(1001) }), 422);
  await messagingResult(await post("/send", member, { source, text: "大".repeat(6000) }), 413);

  const key = randomUUID(), marker = "synthetic-direct-" + randomUUID();
  const start = () => ok(post("/send", member, { source, text: marker }, key));
  const [first, retry] = await Promise.all([start(), start()]);
  assert.equal(first.message.seq, 1);
  assert.deepEqual(first, retry);
  await messagingResult(await post("/send", member, { source, text: "同键不同内容" }, key), 409);
  const threadId = first.threadId, path = "/threads/" + threadId;
  for (const cursor of [threadId, threadId + "~2026-12-01T00:00:00.123980Z"]) {
    assert.deepEqual((await ok(get("/threads?before=" + cursor, leader))).items, []);
  }
  await messagingResult(await get("/threads?before=" + threadId + "~bad-date", leader), 422);
  await messagingResult(await post("/send", member, { source, threadId, text: "混合收件人" }), 422);
  await denied(get(path, admin));
  await denied(post(path + "/read", reviewer, { seq: 1 }));
  await denied(post("/send", admin, { threadId, text: "非参与人" }));
  await denied(post("/report", reviewer, { messageId: first.message.id, reason: "非参与人" }));
  assert.equal((await ok(get("/unread", leader))).unread, 1);
  const attempts = await Promise.all(["二", "三", "四"].map(text => post("/send", member, { threadId, text })));
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 200, 409]);
  assert.deepEqual(await start(), first);
  assert.deepEqual((await ok(get(path + "?before=3", leader))).items.map((item: { seq: number }) => item.seq), [1, 2]);
  assert.deepEqual((await ok(get(path + "?after=1", leader))).items.map((item: { seq: number }) => item.seq), [2, 3]);
  assert.equal((await ok(get("/unread", leader))).unread, 3);
  await messagingResult(await post(path + "/read", leader, { seq: 4 }), 409);
  for (const seq of [2, 1]) await ok(post(path + "/read", leader, { seq }));
  assert.equal((await ok(get("/unread", leader))).unread, 1);
  assert.equal((await ok(get(path, member))).thread.peerReadSeq, 2);

  const application = await ok(postMessaging("/api/teams/" + team.teamId + "/applications", member, { expectedVersion: team.teamVersion, message: "申请加入" }));
  const reply = await ok(post("/send", leader, { source: { kind: "application", id: application.applicationId }, text: "队长回复" }));
  assert.equal(reply.threadId, threadId);
  await ok(post("/send", member, { threadId, text: "回复后继续" }));
  const approved = await ok(postMessaging("/api/team-applications/" + application.applicationId + "/leader-review", leader, { action: "approve", expectedVersion: application.version }));
  assert.equal((await ok(post("/resolve", leader, { source: { kind: "membership", id: approved.membershipId } }))).thread.id, threadId);
  const submit = await messagingResult(await postMessaging("/api/applications", leader, {
    competitionId: messagingCompetitionId, mode: "team", teamId: team.teamId, expectedTeamVersion: approved.teamVersion,
  }), 201);
  const registration = { kind: "registration", id: submit.application.id };
  assert.equal((await ok(post("/resolve", reviewer, { source: registration }))).thread.canSend, true);
  await denied(post("/send", reviewer, { source: otherRegistration, text: "越界" }));
  const review = await ok(post("/send", reviewer, { source: registration, text: "核对报名" }));
  const official = await ok(post("/send", admin, { source: registration, text: "正式报名" }));
  const directKey = randomUUID();
  const contactUser = () => post("/send", admin, { source: personal, text: "全站联系" }, directKey);
  const direct = await ok(contactUser());
  assert.equal(new Set([review.threadId, official.threadId, direct.threadId, threadId]).size, 4);
  const list = await ok(get("/threads", leader));
  assert.ok(list.items.every((row: Record<string, unknown>) => !("canSend" in row) && !("sourceId" in row)));
  assert.deepEqual(list.items.map((item: { kind: string }) => item.kind).sort(), ["admin", "registration", "registration", "team"]);
  assert.doesNotMatch(JSON.stringify(list), /@example.invalid|1380000100/);
  await ok(post("/send", leader, { threadId: direct.threadId, text: "学生回复管理员" }));
  await ok(post("/send", leader, { threadId: review.threadId, text: "学生回复赛事管理员" }));
  await denied(get("/threads/" + review.threadId, admin));
  await pool.query(`UPDATE role_assignment SET revoked_at=now() WHERE user_id=(SELECT id FROM "user" WHERE email=$1)`, [accounts.reviewer]);
  await denied(get("/threads/" + review.threadId, reviewer));
  assert.deepEqual((await ok(get("/threads", reviewer))).items, []);
  assert.equal((await ok(get("/threads/" + review.threadId, leader))).thread.canSend, false);

  await denied(post("/resolve", leader, { source: site }));
  await denied(post("/resolve", member, { source: { kind: "site", id: randomUUID() } }));
  const inquiry = await ok(post("/send", member, { source: site, text: "网站咨询" }));
  assert.notEqual(inquiry.threadId, threadId);
  const inquiryPath = "/threads/" + inquiry.threadId;
  assert.equal((await ok(get(inquiryPath, member))).thread.peer.role, "staff");
  assert.equal((await ok(get("/threads?kind=site", leader))).items.length, 1);
  await denied(get(inquiryPath, admin));
  await ok(post("/send", leader, { threadId: inquiry.threadId, text: "网站答复" }));
  await pool.query("DELETE FROM site_team_member WHERE user_id=$1", [current]);
  assert.deepEqual(await directory(), { members: [] });
  await denied(get(inquiryPath, leader));
  await messagingResult(await post("/send", member, { threadId: inquiry.threadId, text: "解绑后" }), 409);

  await ok(post(path + "/settings", member, { muted: true }));
  assert.equal((await ok(get(path, member))).thread.muted, true);
  await ok(post(path + "/settings", leader, { blocked: true }));
  await messagingResult(await post("/send", member, { threadId, text: "拉黑后" }), 409);
  await ok(post(path + "/settings", leader, { blocked: false }));
  await ok(post("/report", leader, { messageId: first.message.id, reason: "合成举报" + marker }));
  await ok(post("/report", leader, { messageId: direct.message.id, reason: "不能自行处理" }));
  await denied(get("/reports", member));
  const reports = (await ok(get("/reports", admin))).items;
  assert.equal(reports.length, 1);
  assert.equal(reports[0].text, marker);
  assert.doesNotMatch(JSON.stringify(reports), /队长回复|回复后继续/);
  await ok(post("/reports", admin, { id: reports[0].id, action: "restrict" }));
  assert.deepEqual((await ok(get("/reports", admin))).items, []);
  await messagingResult(await post("/send", member, { threadId, text: "禁言后" }), 409);
  await pool.query(`UPDATE "user" SET status='disabled' WHERE email=$1`, [accounts.member]);
  assert.ok([401, 403].includes((await get(path, member)).status));
  assert.equal((await ok(get(path, leader))).thread.canSend, false);
  // One denied send and two successful sends above. Retries consume rate budget but
  // must not create a new message or audit receipt.
  for (let attempt = 4; attempt <= 30; attempt++) assert.deepEqual(await ok(contactUser()), direct);
  const stopped = await contactUser();
  assert.ok(Number(stopped.headers.get("retry-after")) > 0);
  await messagingResult(stopped, 429);
  const limited = await pool.query(`SELECT 1 FROM security_events e JOIN "user" u ON e.user_id=u.id
    WHERE e.event_type='messaging.rate_limited' AND e.source='app' AND u.email=$1 AND e.status=429`, [accounts.admin]);
  assert.equal(limited.rowCount, 1);
  assert.equal((await pool.query("SELECT status FROM registration WHERE registration_no=$1", [registration.id])).rows[0].status, "submitted");
  const actions = await pool.query("SELECT action FROM messaging_audit WHERE target_id=$1 ORDER BY created_at", [current]);
  assert.deepEqual(actions.rows.map(row => row.action), ["send", "send", "send"]);
  for (const table of ["messaging_message", "messaging_report", "messaging_audit", "event_log", "api_error_log", "security_events"]) {
    const records = await pool.query(`SELECT 1 FROM ${table} t WHERE strpos(to_jsonb(t)::text,$1)>0 LIMIT 1`, [marker]);
    assert.equal(records.rowCount, 0, "Plaintext marker found in " + table);
  }
  assert.ok(!serverOutput.includes(marker));
});

// This fixture stops the shared API process and must remain the final test.
test("split Web fails closed when the API stops without presenting a previous identity or record", {skip: !webDirectory || !!browserDoneFile}, async () => {
  assert.ok(child); const stopped=new Promise<void>(resolve=>child!.once("exit",()=>resolve())); child.kill(); await stopped;
  const page=await request("/me/applications",{headers:{cookie:studentCookie}}); assert.equal(page.status,503); const text=await page.text(); assert.ok(text.includes("服务暂不可用")); assert.ok(!text.includes("HTTP学生"));
  const gateway=await request("/api/me/applications",{headers:{cookie:studentCookie}}); assert.equal(gateway.status,502); assertSecurity(gateway,true);
});
