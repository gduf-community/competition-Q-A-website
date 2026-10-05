import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, request as rawHttpRequest } from "node:http";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { encode } from "next-auth/jwt";
import { clubsData } from "@/lib/data/clubs";
import { getPublicAssetVersion } from "@/server/services/public-asset-service";
import { createPublicGateway } from "../../gateway/server.mjs";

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
const port = 55440;
const origin = `http://127.0.0.1:${port}`;
const secret = "http-regression-synthetic-secret-32-characters";
const cookieName = "__Secure-authjs.session-token";
const csrf = "synthetic-csrf-token";
const portalIngestToken = "synthetic-portal-write-only-ingest-token-32-characters";
const gatewayToken = "synthetic-trusted-gateway-token-32-characters";
let child: ChildProcess | undefined;
let databaseCreated = false;
let storageRoot: string | undefined;
let serverOutput = "";
let adminCookie = "";
let studentCookie = "";
let avatarKey = "";
let studentId = "";
let redisRequests = 0;
const syntheticRedis = createServer((_request, response) => {
  redisRequests++;
  response.writeHead(500).end("External Redis must not be used by HTTP tests");
});

before(async () => {
  // Build explicitly first. Never invoke the migration-running application start script.
  await readFile(path.join(process.cwd(), ".next", "BUILD_ID"));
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
  const adminId = randomUUID();
  studentId = randomUUID();
  await pool.query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3),($4,$5,$6)', [adminId, "HTTP管理员", `${adminId}@example.invalid`, studentId, "HTTP学生", `${studentId}@example.invalid`]);
  await pool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES ($1,'super_admin','global')", [adminId]);
  const cookieFor = async (uid: string) => `${cookieName}=${await encode({ token: { uid }, secret, salt: cookieName })}; competition_csrf_token=${csrf}`;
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
  const inheritedEnv = { ...process.env, UPSTASH_REDIS_REST_URL: `http://127.0.0.1:${address.port}`, UPSTASH_REDIS_REST_TOKEN: "synthetic-redis-token" };
  child = spawn(process.execPath, [path.join(process.cwd(), "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...inheritedEnv, NODE_ENV: "production", DATABASE_URL: dbUrl.toString(), PG_SSL: "false", AUTH_SECRET: secret, AUTH_URL: origin,
      NEXT_PUBLIC_APP_URL: origin, PERSONAL_DATA_ENCRYPTION_KEY: "http-regression-synthetic-key", MVP_ALLOW_ENV_SESSION_FALLBACK: "false",
      // Explicit empty strings also prevent Next dotenv from restoring external credentials.
      UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: "",
      PUBLIC_PORTAL_INGEST_TOKEN: portalIngestToken,
      TRUSTED_GATEWAY_TOKEN: gatewayToken, GATEWAY_PUBLIC_ORIGIN: "https://portal.example.invalid",
      UPLOAD_STORAGE_DRIVER: "local", UPLOAD_LOCAL_DIR: storageRoot, NEXT_TELEMETRY_DISABLED: "1" },
  });
  for (const stream of [child.stdout, child.stderr]) stream?.on("data", data => { serverOutput = (serverOutput + String(data)).slice(-6000); });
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
  if (child && child.exitCode === null) {
    const stopped = new Promise<void>(resolve => child!.once("exit", () => resolve()));
    child.kill();
    await Promise.race([stopped, delay(5000).then(() => { throw new Error("Local HTTP server did not stop"); })]);
  }
  if (syntheticRedis.listening) await new Promise<void>((resolve, reject) => syntheticRedis.close(error => error ? reject(error) : resolve()));
  const globals = globalThis as typeof globalThis & { __competitionPool?: Pool; __competitionDb?: unknown };
  await globals.__competitionPool?.end(); delete globals.__competitionPool; delete globals.__competitionDb;
  await pool.end();
  try { if (databaseCreated) await setupPool.query(`DROP DATABASE "${databaseName}"`); }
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
  const headers = new Headers(init.headers);
  if (!headers.has("x-forwarded-for")) headers.set("x-forwarded-for", "127.0.0.1");
  headers.set("x-gateway-token", gatewayToken);
  headers.set("x-gateway-client-ip", headers.get("x-forwarded-for")!);
  headers.set("x-forwarded-host", new URL(origin).host); headers.set("x-forwarded-proto", "http");
  return fetch(origin + route, { ...init, headers, redirect: "manual", signal: init.signal ?? AbortSignal.timeout(5000) });
}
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

test("actual HTTP success, auth denial and proxy redirect share production headers", async () => {
  const session = await request("/api/me/session", { headers: { cookie: adminCookie } });
  assert.equal(session.status, 200); assertSecurity(session, true);
  assert.equal((await session.json()).user.role, "super_admin");
  const denied = await request("/api/me/session");
  assert.equal(denied.status, 401); assertSecurity(denied, true);
  const redirect = await request("/login");
  assert.equal(redirect.status, 307); assertSecurity(redirect, true);
  assert.equal(new URL(redirect.headers.get("location")!).pathname, "/sign-in");
  assert.ok(redirect.headers.get("set-cookie")?.includes("competition_csrf_token="));
});

test("controlled gateway checks policy before hits, strips spoofed headers and preserves business origin/CSRF", async () => {
  assert.equal((await fetch(origin+'/api/portal/home')).status,403,'Direct source must reject missing gateway proof');
  assert.equal((await fetch(origin+'/robots.txt')).status,403,'Source restriction includes static paths');
  let renders=0;
  const frontend=createServer((incoming,outgoing) => {
    renders++; assert.equal(incoming.headers.cookie,undefined); assert.equal(incoming.headers['x-gateway-token'],undefined);
    outgoing.writeHead(200,{'content-type':'text/html','cache-control':'public, max-age=60'}).end('<html><a href="/competitions">合成公开门户</a></html>');
  });
  const edgeToken='synthetic-separate-edge-ingress-token-32-characters';
  await new Promise<void>(resolve => frontend.listen(0,'127.0.0.1',resolve));
  const frontendAddress=frontend.address(); if (!frontendAddress || typeof frontendAddress === 'string') throw new Error('Missing frontend address');
  const gateway=createPublicGateway({publicOrigin:'https://portal.example.invalid',businessOrigin:origin,backendOrigin:origin,
    frontendOrigin:`http://127.0.0.1:${frontendAddress.port}`,edgeToken,backendToken:gatewayToken,ingestToken:portalIngestToken,releaseSha:'a'.repeat(40),maxBodyBytes:4096,rateLimit:120});
  await new Promise<void>(resolve => gateway.listen(0,'127.0.0.1',resolve));
  const address=gateway.address(); if (!address || typeof address === 'string') throw new Error('Missing gateway address');
  const entry=`http://127.0.0.1:${address.port}`;
  const call=(page:string,init:RequestInit={},host='portal.example.invalid',ip='127.0.0.1') => new Promise<Response>((resolve,reject) => {
    // Native HTTP preserves the synthetic Host; undici fetch overwrites Host with the URL authority.
    const outgoing=rawHttpRequest(entry+page,{method:init.method ?? 'GET',headers:{host,'x-edge-token':edgeToken,'x-edge-client-ip':ip,...Object.fromEntries(new Headers(init.headers))}},incoming=>{
      const chunks:Buffer[]=[]; incoming.on('data',chunk=>chunks.push(Buffer.from(chunk))); incoming.on('error',reject);
      incoming.on('end',()=>{ const headers=new Headers(); for (let i=0;i<incoming.rawHeaders.length;i+=2) headers.append(incoming.rawHeaders[i],incoming.rawHeaders[i+1]); resolve(new Response(Buffer.concat(chunks),{status:incoming.statusCode,headers})); });
    }); outgoing.on('error',reject); outgoing.setTimeout(10_000,()=>outgoing.destroy(new Error('Synthetic gateway timeout'))); outgoing.end(init.body ? String(init.body) : undefined);
  });
  try {
    assert.equal((await fetch(entry+'/',{headers:{host:'portal.example.invalid'}})).status,403);
    assert.equal((await call('/',{},'evil.example.invalid')).status,400);
    const count=Number((await pool.query("SELECT count(*) AS total FROM event_log WHERE event_type='portal.page_view' AND source_page='/'")).rows[0].total);
    const first=await call('/'); assert.equal(first.status,200,await first.clone().text()); assert.equal(first.headers.get('x-public-cache'),'miss');
    const second=await call('/',{headers:{cookie:adminCookie,'x-forwarded-for':'8.8.8.8',forwarded:'host=evil.example.invalid;proto=http'}});
    assert.equal(second.status,200); assert.equal(second.headers.get('x-public-cache'),'hit'); assert.equal(second.headers.get('set-cookie'),null); assert.equal(renders,1);
    const after=Number((await pool.query("SELECT count(*) AS total FROM event_log WHERE event_type='portal.page_view' AND source_page='/'")).rows[0].total);
    assert.equal(after-count,2,'Both miss and hit are durable page views');
    const policy=(await pool.query("SELECT id,config FROM access_policy WHERE policy_type='regional_access_control' ORDER BY id LIMIT 1")).rows[0];
    await pool.query("UPDATE access_policy SET config=config || '{\"allow_localhost\":false,\"allow_provinces\":[\"北京市\"],\"allow_whitelist\":false,\"block_unknown_region\":true}'::jsonb WHERE id=$1",[policy.id]);
    try { assert.equal((await call('/')).status,403,'A policy change must deny an existing cache hit'); }
    finally { await pool.query('UPDATE access_policy SET config=$2 WHERE id=$1',[policy.id,policy.config]); }
    assert.equal((await call('/',{headers:{cookie:adminCookie,'x-geo-province':'GD','x-forwarded-for':'127.0.0.1'}},'portal.example.invalid','203.0.113.42')).status,403);
    assert.equal(renders,1,'Denied cache hit must not reach frontend');
    assert.equal((await call('/api/me/session',{headers:{cookie:adminCookie}})).status,404);
    assert.equal((await call('/api/portal/events',{method:'POST',body:'{}'})).status,405);
    const assetId=randomUUID(), bucket=`gateway-asset-${assetId}`;
    const assetKey=`uploads/public/award/${bucket}/image.png`;
    const assetDirectory=path.join(storageRoot!,'public','award',bucket), assetFile=path.join(assetDirectory,'image.png');
    const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=','base64');
    await mkdir(assetDirectory,{recursive:true}); await writeFile(assetFile,image);
    await pool.query("INSERT INTO award_certificate(id,user_id,competition_id,competition_title,image_url,status,show_on_homepage) VALUES ($1,$2,$3,'网关合成证书',$4,'approved',true)",[assetId,studentId,bucket,assetKey]);
    const home=await (await call('/api/portal/home')).json();
    const assetUrl=home.data.awardShowcaseEntries.find((row:{id:string})=>row.id===assetId).imageUrl;
    assert.ok(assetUrl.startsWith('/api/portal/assets?'));
    const firstImage=await call(assetUrl); assert.equal(firstImage.status,200,await firstImage.clone().text()); assert.equal(firstImage.headers.get('x-public-cache'),'miss');
    assert.equal(firstImage.headers.get('content-type'),'image/png'); assert.deepEqual(Buffer.from(await firstImage.arrayBuffer()),image);
    await rm(assetFile); // Synthetic source is absent: a hit proves the app does not read full file bytes.
    const secondImage=await call(assetUrl); assert.equal(secondImage.status,200); assert.equal(secondImage.headers.get('x-public-cache'),'hit');
    assert.deepEqual(Buffer.from(await secondImage.arrayBuffer()),image); assert.equal(secondImage.headers.get('set-cookie'),null);
    await pool.query("UPDATE award_certificate SET status='rejected' WHERE id=$1",[assetId]);
    assert.equal((await call(assetUrl)).status,404,'A cached image cannot bypass withdrawal');
    await pool.query('DELETE FROM award_certificate WHERE id=$1',[assetId]);
    const business=new URL(origin).host;
    const session=await call('/api/me/session',{headers:{cookie:adminCookie}},business); assert.equal(session.status,200); assertSecurity(session,true);
    const write={method:'POST',headers:{cookie:adminCookie,origin,'content-type':'application/json'},body:'{broken'};
    assert.equal((await call('/api/admin/competitions',write,business)).status,403,'Missing CSRF');
    assert.equal((await call('/api/admin/competitions',{...write,headers:{...write.headers,'x-csrf-token':'wrong'}},business)).status,403);
    assert.equal((await call('/api/admin/competitions',{...write,headers:{...write.headers,'x-csrf-token':csrf}},business)).status,400,'Valid guard reaches malformed JSON');
    assert.equal((await call('/api/admin/competitions',{...write,headers:{...write.headers,origin:'https://portal.example.invalid','x-forwarded-host':'portal.example.invalid','x-csrf-token':csrf}},business)).status,403);
    assert.equal((await call('/api/admin/competitions',{...write,headers:{...write.headers,'x-csrf-token':csrf},body:'a'.repeat(4097)},business)).status,413);
    await pool.query('ALTER TABLE event_log RENAME TO unavailable_gateway_metrics');
    try { assert.equal((await call('/')).status,503,'Failed durable metric must not acknowledge page delivery'); }
    finally { await pool.query('ALTER TABLE unavailable_gateway_metrics RENAME TO event_log'); }
    let throttled:Response | undefined;
    for (let attempt=0;attempt<121;attempt++) { throttled=await call('/api/me/session'); if (throttled.status === 429) break; }
    assert.equal(throttled!.status,429); assert.ok(Number(throttled!.headers.get('retry-after'))>0);
  } finally {
    gateway.closeAllConnections(); frontend.closeAllConnections();
    await Promise.all([new Promise<void>((resolve,reject)=>gateway.close(error=>error?reject(error):resolve())),new Promise<void>((resolve,reject)=>frontend.close(error=>error?reject(error):resolve()))]);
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

test("actual regional proxy block returns JSON or redirect with private security headers", async () => {
  const headers = { "x-forwarded-for": "203.0.113.42", "x-geo-country": "CN", "x-geo-province": "BJ" };
  const api = await request("/api/me/session", { headers });
  assert.equal(api.status, 403); assertSecurity(api, true);
  assert.ok((await api.json()).reason);
  const page = await request("/competitions", { headers });
  assert.equal(page.status, 307); assertSecurity(page, true);
  assert.equal(new URL(page.headers.get("location")!).pathname, "/errors/forbidden");
});

test("actual authenticated download preserves private caching and MIME", async () => {
  const response = await request(`/api/uploads?key=${encodeURIComponent(avatarKey)}`, { headers: { cookie: studentCookie } });
  assert.equal(response.status, 200); assertSecurity(response);
  assert.equal(response.headers.get("cache-control"), "private, max-age=60");
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.ok(response.headers.get("content-disposition")?.includes("http.png"));
  assert.ok((await response.arrayBuffer()).byteLength > 0);
});

test("actual guarded rate-limit response retains Retry-After and private headers", async () => {
  for (let attempt = 0; attempt < 13; attempt++) {
    const response = await request("/api/uploads", { method: "POST", body: new FormData(),
      headers: { origin, cookie: studentCookie, "x-csrf-token": csrf } });
    assertSecurity(response, true);
    assert.equal(response.status, attempt < 12 ? 400 : 429, await response.text());
    if (attempt === 12) assert.ok(Number(response.headers.get("retry-after")) > 0);
  }
  assert.equal(redisRequests, 0, "HTTP tests must never contact the inherited Redis endpoint");
});

test("submission and resubmission return actionable 400s for competition policy errors", async () => {
  const userId = randomUUID(), competitionId = randomUUID();
  const email = `${userId}@example.invalid`;
  await pool.query('INSERT INTO "user" (id,name,email,student_no,college,major,grade,phone) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [userId, "HTTP报名学生", email, "20260001", "金融学院", "金融学", "2026", "13800000000"]);
  await pool.query(`INSERT INTO competition (id,slug,title,category,status,summary,department,registration_mode,max_team_size,max_advisors,advisors_required)
    VALUES ($1,$2,'HTTP报名比赛','数学','registration_open','测试','学院','individual',1,1,true)`, [competitionId, competitionId]);
  const cookie = `${cookieName}=${await encode({ token: { uid: userId }, secret, salt: cookieName })}; competition_csrf_token=${csrf}`;
  const headers = { origin, cookie, "x-csrf-token": csrf, "Content-Type": "application/json" };
  const advisor = { name: "老师", college: "金融学院", major: "金融学", phone: "13800000001", email: "teacher@example.invalid" };
  const input = { competitionId, mode: "individual", applicantName: "HTTP报名学生", email, studentId: "20260001",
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
  assert.equal(denied.status, 403); assertSecurity(denied, true);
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

test("actual content routes create, update and read the stored competition and notice bodies", async () => {
  const headers = { origin, cookie: adminCookie, "x-csrf-token": csrf, "content-type": "application/json" };
  const created = await request("/api/admin/competitions", { method: "POST", headers, body: JSON.stringify({
    title: "HTTP内容比赛", category: "数学", competitionYear: 2026, recognition: "unlisted", summary: "摘要",
    department: "合成学院", registrationMode: "individual", maxTeamSize: 1, description: "<p>比赛正文</p>",
  }) });
  assert.equal(created.status, 201); assertSecurity(created, true);
  const { competition } = await created.json();
  assert.equal(competition.description, "<p>比赛正文</p>");
  const noticeResponse = await request("/api/admin/notices", { method: "POST", headers, body: JSON.stringify({
    competitionId: competition.id, title: "HTTP内容通知", content: "<p>通知正文</p>", status: "draft",
  }) });
  assert.equal(noticeResponse.status, 201); assertSecurity(noticeResponse, true);
  const { notice } = await noticeResponse.json();
  const updated = await request(`/api/admin/notices/${notice.id}`, { method: "PATCH", headers,
    body: JSON.stringify({ competitionId: null, content: "<p>更新正文</p>" }) });
  assert.equal(updated.status, 200); assertSecurity(updated, true);
  const result = (await updated.json()).notice;
  assert.equal(result.competitionId, null); assert.equal(result.content, "<p>更新正文</p>");
  const fresh = await request("/api/admin/notices", { headers: { cookie: adminCookie } });
  assert.equal((await fresh.json()).notices.find((item: { id: string }) => item.id === notice.id).content, "<p>更新正文</p>");
});

test("public competition HTTP returns bounded summaries, excludes hidden totals and rejects invalid filters", async () => {
  const prefix = `http-summary-${randomUUID()}`;
  await pool.query(`INSERT INTO competition(slug,title,category,summary,department,status)
    VALUES ($1,$1,'合成','摘要','合成','upcoming'),($2,$2,'合成','隐藏','合成','draft')`, [prefix, prefix + "-hidden"]);
  const response = await request(`/api/competitions?keyword=${prefix}&limit=1`);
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
  const hidden = await request(`/api/competitions?keyword=${prefix}&status=draft`);
  assert.equal((await hidden.json()).total, 0);
  for (const query of ["limit=101", "offset=-1", "status=unknown", "year=NaN"]) {
    const invalid = await request(`/api/competitions?${query}`);
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, "INVALID_REQUEST");
  }
});

test("homepage summary migration retains anonymous and authenticated business links", async () => {
  const anonymous = await request("/");
  const signedIn = await request("/", { headers: { cookie: adminCookie } });
  assert.equal(anonymous.status, 200);
  assert.equal(signedIn.status, 200);
  const anonymousHtml = await anonymous.text();
  const signedInHtml = await signedIn.text();
  assert.ok(anonymousHtml.includes('/sign-in'));
  assert.ok(signedInHtml.includes('/me/applications'));
  assert.ok(signedInHtml.includes("HTTP管理员"));
  assert.equal(anonymousHtml.includes("HTTP管理员"), false);
  assert.ok(anonymousHtml.includes('/competitions'));
  assert.ok(signedInHtml.includes('/competitions'));
});

test("public cache ignores two account cookies, emits no Set-Cookie and rechecks withdrawal before old hits", async () => {
  const responses = await Promise.all([request('/api/portal/home'),
    request('/api/portal/home',{ headers: { cookie: adminCookie } }),
    request('/api/portal/home',{ headers: { cookie: studentCookie } })]);
  const bodies = [];
  for (const response of responses) {
    assert.equal(response.status,200,await response.clone().text());
    assertSecurity(response);
    assert.equal(response.headers.get('set-cookie'),null);
    assert.ok(response.headers.get('cache-control')?.includes('must-revalidate'));
    bodies.push(await response.json());
  }
  assert.deepEqual(bodies[0],bodies[1]);
  assert.deepEqual(bodies[0],bodies[2]);
  assert.equal(JSON.stringify(bodies[0]).includes('HTTP管理员'),false);
  const id = randomUUID();
  const title = `cached-${id}`;
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES ($1::uuid,$1::text,$2,'合成','摘要','合成','upcoming')", [id,title]);
  const before = await (await request(`/api/portal/competitions?keyword=${title}`)).json();
  assert.equal(before.data.total,1);
  await pool.query("UPDATE competition SET status='draft' WHERE id=$1",[id]);
  const after = await (await request(`/api/portal/competitions?keyword=${title}`)).json();
  assert.notEqual(after.generation,before.generation);
  assert.equal(after.data.total,0);
  await pool.query('ALTER TABLE award_certificate RENAME TO unavailable_award_fixture');
  try {
    const failed = await request('/api/portal/home');
    assert.equal(failed.status,503);
    assert.equal((await failed.json()).code,'UNAVAILABLE');
    assertSecurity(failed,true);
    assert.equal(failed.headers.get('set-cookie'),null);
  } finally { await pool.query('ALTER TABLE unavailable_award_fixture RENAME TO award_certificate'); }
});

test("portal ingestion durably acknowledges deduplicated anonymous events and rejects private/browser payloads", async () => {
  const id = randomUUID();
  const headers = { authorization: `Bearer ${portalIngestToken}`, 'content-type': 'application/json' };
  const body = JSON.stringify({ id,page:'/',cache:'hit' });
  for (let attempt=0;attempt<2;attempt++) {
    const response = await request('/api/portal/events',{ method:'POST',headers,body });
    assert.equal(response.status,202,await response.text());
    assert.equal(response.headers.get('set-cookie'),null);
    assertSecurity(response,true);
  }
  const stored = await pool.query('SELECT user_id,metadata_json FROM event_log WHERE id=$1',[id]);
  assert.equal(stored.rowCount,1);
  assert.equal(stored.rows[0].user_id,null);
  assert.deepEqual(stored.rows[0].metadata_json,{ cache:'hit' });
  assert.equal((await request('/api/portal/events',{method:'POST',headers:{...headers,origin},body})).status,403);
  assert.equal((await request('/api/portal/events',{method:'POST',body})).status,403);
  assert.equal((await request('/api/portal/events',{method:'POST',headers,body:JSON.stringify({id,page:'/admin',cache:'hit'})})).status,400);
  assert.equal((await request('/api/portal/events',{method:'POST',headers,body:JSON.stringify({id,page:'/',cache:'hit',userId:studentId})})).status,400);
  assert.equal((await request('/api/portal/events',{method:'POST',headers,body:'a'.repeat(4097)})).status,413);
  await pool.query('ALTER TABLE event_log RENAME TO unavailable_event_fixture');
  try { assert.equal((await request('/api/portal/events',{method:'POST',headers,body})).status,503); }
  finally { await pool.query('ALTER TABLE unavailable_event_fixture RENAME TO event_log'); }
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
  await pool.query("UPDATE award_certificate SET status='approved' WHERE id=$1",[id]);
  const urls=[];
  for (const key of keys) {
    const version=await getPublicAssetVersion(key); assert.ok(version);
    const url=`/api/portal/assets?key=${encodeURIComponent(key)}&version=${version}`; urls.push(url);
    const response=await request(url); assert.equal(response.status,200); assert.equal(response.headers.get('set-cookie'),null);
    assert.equal(response.headers.get('content-type'),'image/png'); assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
    assert.equal((await request(old(key))).status,200);
    assert.equal((await request(`/_next/image?url=${encodeURIComponent(url)}&w=640&q=75`)).status,400);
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


test("actual club and experience adapters retain ownership, conflict status and shared security headers", async () => {
  const adminHeaders = { origin, cookie: adminCookie, "x-csrf-token": csrf, "content-type": "application/json" };
  const studentHeaders = { ...adminHeaders, cookie: studentCookie };
  const clubPath = '/api/me/clubs/' + clubsData[0].id + '/contents';
  const denied = await request(clubPath, { method: "POST", headers: studentHeaders,
    body: JSON.stringify({ contentType: "announcement", title: "无权限", content: "<p>正文</p>" }) });
  assert.equal(denied.status, 403); assertSecurity(denied, true);
  const createClub = await request(clubPath, { method: "POST", headers: adminHeaders,
    body: JSON.stringify({ contentType: "announcement", title: "HTTP社团", content: "<p>社团正文</p>" }) });
  assert.equal(createClub.status, 201); assertSecurity(createClub, true);
  const club = (await createClub.json()).data;
  const updateClub = await request(clubPath + '/' + club.id, { method: "PATCH", headers: adminHeaders,
    body: JSON.stringify({ content: "<p>社团修改</p>" }) });
  assert.equal(updateClub.status, 200); assertSecurity(updateClub, true);
  const freshClub = await request(clubPath + '/' + club.id, { headers: adminHeaders });
  assert.equal((await freshClub.json()).data.content, "<p>社团修改</p>");
  await pool.query("UPDATE club_content SET status='pending_review' WHERE id=$1", [club.id]);
  const clubConflict = await request(clubPath + '/' + club.id, { method: "PATCH", headers: adminHeaders, body: JSON.stringify({ title: "不能覆盖" }) });
  assert.equal(clubConflict.status, 409); assertSecurity(clubConflict, true);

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
});
