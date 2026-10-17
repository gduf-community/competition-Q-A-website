import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { cpus, totalmem } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const option = (key, fallback) => { const index = args.indexOf(key); return index < 0 ? fallback : args[index + 1]; };
const label = option("--label", "baseline");
if (!/^[a-z0-9-]+$/.test(label)) throw new Error("Use a simple unique measurement label");
const output = path.join(root, "build", "performance", label);
try { if ((await readdir(output)).length) throw new Error("Measurement label already exists; use a fresh label"); }
catch (error) { if (error.code !== "ENOENT") throw error; }
await mkdir(output, { recursive: true });
const preload = pathToFileURL(path.join(root, "scripts", "performance-sampler.mjs")).href;
const git = (cwd, ...parameters) => execFileSync("git", parameters, { cwd, encoding: "utf8", windowsHide: true }).trim();

if (args.includes("--geo")) {
  // One cold process per source; reusing a process would contaminate first-load attribution.
  const moduleUrl=pathToFileURL(path.resolve(option("--geo-module",path.join(root,"src/lib/security/situation-geo.ts")))).href;
  for (const source of ["local", "cidr", "builtin", "header", "fallback", "city-policy", "city-isp", "snapshot", "mapping"]) {
    const code = `const imported=await import(${JSON.stringify(moduleUrl)}); const {resolveSituationGeo,hydrateSituationGeoSnapshot}=imported.default || imported;
      const source=${JSON.stringify(source)};
      const headers=source==='header'?new Headers({'x-geo-country':'CN','x-geo-province':'GD'}):undefined;
      const ip={local:'127.0.0.1',cidr:'192.0.2.4',builtin:'112.96.0.1',header:'9.9.9.9',fallback:'9.9.9.9','city-policy':'1.2.3.4','city-isp':'1.2.3.4',snapshot:'9.9.9.9',mapping:'9.9.9.9'}[source];
      const fixture={country:'中国',province:'广东省',city:'广州',isp:'Synthetic ISP',lng:113.2644,lat:23.1291,source:'persisted'};
      const lookup=()=>source==='mapping'?hydrateSituationGeoSnapshot({ip,mapping:fixture}):source==='snapshot'?hydrateSituationGeoSnapshot({ip,...fixture}):resolveSituationGeo({ip,headers,includeIsp:source!=='city-policy'});
      const before=process.memoryUsage(); const start=performance.now(); const cold=lookup(); const coldMs=performance.now()-start;
      const first=process.memoryUsage(); const warmStart=performance.now(); let hot;
      const iterations=['snapshot','mapping'].includes(source)?1000:1;
      for(let i=0;i<iterations;i++)hot=lookup();
      const warmMs=performance.now()-warmStart;
      console.log(JSON.stringify({source,before,first,hot:process.memoryUsage(),coldMs,warmMs,iterations,location:cold,hotSame:JSON.stringify(cold)===JSON.stringify(hot)}));`;
    const result = execFileSync(process.execPath, ["--import", preload, "--import", "tsx", "--input-type=module", "-e", code], {
      cwd: root, encoding: "utf8", windowsHide: true,
      env: { ...process.env, WEB_TRUSTED_ORIGIN: "", PERF_SAMPLE_DIR: output, PERF_ROLE: source,
        SECURITY_GEO_CIDR_MAP: JSON.stringify([{cidr:"192.0.2.0/24",country:"CN",province:"GD"}]) },
    });
    await writeFile(path.join(output, `${source}.json`), result);
  }
  console.log("Geo cold/hot samples: " + output);
  process.exit(0);
}

// Never load .env or use DATABASE_URL as a fallback. Only a disposable local test DB.
const rawUrl = process.env.TEST_DATABASE_URL;
if (!rawUrl) throw new Error("TEST_DATABASE_URL is required");
const databaseUrl = new URL(rawUrl);
if (!["postgres:", "postgresql:"].includes(databaseUrl.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(databaseUrl.hostname)
    || !/^\/[a-z0-9_]+_test$/.test(databaseUrl.pathname) || databaseUrl.search) throw new Error("Use a loopback PostgreSQL *_test database without options");
const apiDirectory = path.resolve(option("--api-directory", path.join(root, "build/api")));
const apiSource = path.resolve(option("--api-source", root));
let runtimeManifest;
try { runtimeManifest = JSON.parse(await readFile(path.join(apiDirectory,"runtime-manifest.json"),"utf8")); }
catch (error) { if (error.code !== "ENOENT") throw error; }
if (runtimeManifest) {
  if (runtimeManifest.unit !== "api" || runtimeManifest.repository !== "gduf-community/competition-Q-A-website" || !/^[a-f0-9]{40}$/.test(runtimeManifest.sha) || runtimeManifest.server !== "build/api/server.js") throw new Error("Invalid frozen API runtime identity");
  const archiveHash = createHash("sha256").update(await readFile(path.join(apiDirectory,"runtime.tar.gz"))).digest("hex");
  if (archiveHash !== runtimeManifest.payloadSha256) throw new Error("Frozen API runtime archive digest differs");
}
const apiServer = path.join(apiDirectory,runtimeManifest ? runtimeManifest.server : ".next/standalone/build/api/server.js");
const apiBuildDirectory = runtimeManifest ? path.dirname(apiServer) : apiDirectory;
const webDirectory = path.resolve(option("--web-directory", ""));
if (!args.includes("--web-directory")) throw new Error("A built current Web checkout is required; API/403 requests cannot substitute for GET /");
const port = Number(option("--port", "56583"));
const holdSeconds = Number(option("--hold-seconds", "1800"));
if (!Number.isInteger(port) || port < 1024 || port > 65000 || !Number.isFinite(holdSeconds) || holdSeconds < 0) throw new Error("Invalid port or hold interval");
const apiOrigin = `http://127.0.0.1:${port}`;
const webOrigin = `http://127.0.0.1:${port + 2}`;
const databaseName = `perf_${randomUUID().replaceAll("-", "")}_test`;
const setup = new Pool({ connectionString: rawUrl });
databaseUrl.pathname = "/" + databaseName;
const pool = new Pool({ connectionString: databaseUrl.toString() });
const children = [];
const logs = [];
const storage = path.join(output, "objects");
let created = false;
let ingress;
const fixtures = [
  `INSERT INTO "user"(id,name,email,college) SELECT md5('perf-user-'||n)::uuid,'合成人物'||n,'perf-'||n||'@example.invalid','合成学院' FROM generate_series(1,120) n`,
  `INSERT INTO hall_of_fame_entry(user_id,tag,bio,status,display_order) SELECT id,'合成荣誉','合成简介','active',row_number() OVER(ORDER BY id) FROM "user"`,
  `INSERT INTO competition(id,slug,title,category,summary,description,description_storage_key,department,status,competition_year) SELECT md5('perf-competition-'||n)::uuid,'perf-'||n,'合成比赛'||n,'数学','合成摘要',repeat('正文',10000),'uploads/private/rich_text/perf-'||n||'/content.html','合成学院','registration_open',2026 FROM generate_series(1,12) n`,
  `INSERT INTO award_certificate(user_id,competition_id,competition_title,image_url,status,show_on_homepage) SELECT id,'perf-1','合成比赛1','/synthetic.png','approved',true FROM "user" LIMIT 10`,
];
function start(role, arguments_, cwd, environment) {
  const child = spawn(process.execPath, [...(args.includes("--no-sampling")?[]:["--import",preload]), ...arguments_], { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...environment, PERF_SAMPLE_DIR: output, PERF_ROLE: role } });
  children.push(child);
  child.stdout.on("data", data => logs.push({role, text:String(data)}));
  child.stderr.on("data", data => logs.push({role, text:String(data)}));
  return child;
}
const percentile = (values, fraction) => values.toSorted((a,b) => a-b)[Math.max(0, Math.ceil(values.length * fraction) - 1)];
const requests = [];
async function request(pathname, phase) {
  const start = performance.now();
  const response = await fetch(webOrigin + pathname, {headers:{accept:"text/html"}});
  const body = await response.text();
  const record = {phase, path:pathname, status:response.status, bytes:Buffer.byteLength(body), ms:performance.now()-start};
  requests.push(record);
  assert.equal(response.status,200,`${phase} ${pathname}: ${body.slice(0,200)}`);
  if (pathname === "/") assert.ok(body.includes("合成比赛") && body.includes("合成人物"), "GET / must actually render the homepage fixture");
}
async function burst(phase) {
  // The original 12 non-home paths, order and arrival times are unavailable.
  // This is a disclosed synthetic trace: 53 / + 12 /competitions, eight workers.
  const paths = Array.from({length:65},(_,index)=>index<53?"/":"/competitions");
  let next = 0;
  const startedAt = new Date().toISOString();
  await Promise.all(Array.from({length:8},async()=>{ while(next<paths.length) await request(paths[next++],phase); }));
  const rows=requests.filter(row=>row.phase===phase);
  const homes=rows.filter(row=>row.path==="/");
  return {phase,startedAt,completedAt:new Date().toISOString(),count:rows.length,home:rows.filter(row=>row.path==="/").length,
    p50Ms:percentile(rows.map(row=>row.ms),0.5),p95Ms:percentile(rows.map(row=>row.ms),0.95),homeP50Ms:percentile(homes.map(row=>row.ms),0.5),homeP95Ms:percentile(homes.map(row=>row.ms),0.95),failed:rows.filter(row=>row.status!==200).length};
}
try {
  const apiBuildId=(await readFile(path.join(apiBuildDirectory,".next/BUILD_ID"),"utf8")).trim();
  const webBuildId=(await readFile(path.join(webDirectory,".next/BUILD_ID"),"utf8")).trim();
  await setup.query(`CREATE DATABASE "${databaseName}"`); created=true;
  for (const file of (await readdir(path.join(root,"src/lib/db/migrations"))).filter(name=>name.endsWith(".sql")).sort()) await pool.query(await readFile(path.join(root,"src/lib/db/migrations",file),"utf8"));
  for (const statement of fixtures) await pool.query(statement);
  await mkdir(storage,{recursive:true});
  const common={...process.env,NODE_ENV:"production",NEXT_TELEMETRY_DISABLED:"1",HOSTNAME:"127.0.0.1",WEB_TRUSTED_ORIGIN:webOrigin,
    API_SERVICE_TOKEN:"c".repeat(64),UPSTASH_REDIS_REST_URL:"",UPSTASH_REDIS_REST_TOKEN:""};
  start("api",[apiServer],apiBuildDirectory,{...common,PORT:String(port),DATABASE_URL:databaseUrl.toString(),PG_SSL:"false",PG_POOL_MAX:"10",
    AUTH_SECRET:"performance-synthetic-secret-32-characters",AUTH_URL:webOrigin,NEXT_PUBLIC_APP_URL:webOrigin,PERSONAL_DATA_ENCRYPTION_KEY:"performance-synthetic-key",MVP_ALLOW_ENV_SESSION_FALLBACK:"false",UPLOAD_STORAGE_DRIVER:"local",UPLOAD_LOCAL_DIR:storage});
  const webEnv=Object.fromEntries(["PATH","SystemRoot","ComSpec","TEMP","TMP","USERPROFILE"].filter(key=>process.env[key]).map(key=>[key,process.env[key]]));
  start("web",[path.join(webDirectory,"node_modules/next/dist/bin/next"),"start","--hostname","127.0.0.1","--port",String(port+1)],webDirectory,{...webEnv,NODE_ENV:"production",NEXT_TELEMETRY_DISABLED:"1",API_ORIGIN:apiOrigin,API_SERVICE_TOKEN:"c".repeat(64),WEB_RELEASE_MODE:"public",WEB_TRUSTED_ORIGIN:webOrigin,WEB_CLIENT_IP_HEADER:"x-real-ip"});
  ingress=createServer((incoming,response)=>{
    const upstream=httpRequest({hostname:"127.0.0.1",port:port+1,path:incoming.url,method:incoming.method,headers:{...incoming.headers,host:`127.0.0.1:${port+2}`,"x-real-ip":"127.0.0.1"}},result=>{response.writeHead(result.statusCode,result.headers);result.pipe(response);});
    upstream.on("error",()=>response.writeHead(502).end());incoming.pipe(upstream);
  });
  await new Promise(resolve=>ingress.listen(port+2,"127.0.0.1",resolve));
  for(let attempt=0;attempt<120;attempt++) {
    try { const api=await fetch(apiOrigin+"/api/health"); const web=await fetch(webOrigin+"/team"); if(api.ok&&web.ok) break; } catch { /* startup */ }
    if(attempt===119) throw new Error("Production servers did not start: "+JSON.stringify(logs.slice(-6)));
    await delay(500);
  }
  const checkoutSha=git(apiSource,"rev-parse","HEAD");
  const manifest={label,apiSha:runtimeManifest?.sha ?? checkoutSha,apiCheckoutSha:checkoutSha,apiDirty:git(apiSource,"status","--porcelain"),runtime:runtimeManifest ?? null,webSha:git(webDirectory,"rev-parse","HEAD"),webDirty:git(webDirectory,"status","--porcelain"),apiBuildId,webBuildId,node:process.version,next:"16.1.1",
    fixtureHash:createHash("sha256").update(JSON.stringify(fixtures)).digest("hex"),fixture:{competitions:12,activePeople:120,awards:10},units:"bytes; MiB=bytes/1048576; external includes arrayBuffers; RSS is independent",
    processes:children.map(child=>child.pid),machine:{cpu:cpus()[0].model,logicalCpus:cpus().length,totalMemory:totalmem()},poolMax:10,storage:"local synthetic",arrival:"8 workers, no imposed pacing",identity:"anonymous; loopback geo",originalTraceAvailable:false,sampling:!args.includes("--no-sampling"),holdSeconds};
  await writeFile(path.join(output,"manifest.json"),JSON.stringify(manifest,null,2));
  await delay(1100);
  const phases=[{phase:"before",at:new Date().toISOString()},await burst("cold")];
  await delay(1100);
  phases.push(await burst("warm"));
  await delay(1100);
  const apiSamples = (await readdir(output)).filter(name => /^api-\d+\.jsonl$/.test(name));
  const observed = await Promise.all(apiSamples.map(async name => JSON.parse((await readFile(path.join(output,name),"utf8")).trim().split("\n").at(-1))));
  if (!args.includes("--no-sampling")) assert.ok(observed.some(sample => sample.counters.queries > 0), "SQL instrumentation missed the runtime pg instance; zero is not valid evidence");
  const completed=Date.now();
  await writeFile(path.join(output,"requests.json"),JSON.stringify(requests,null,2));
  console.log(JSON.stringify({label,phases,waitingSeconds:holdSeconds}));
  for(const seconds of [300,1800]) if(seconds<=holdSeconds) { await delay(Math.max(0,completed+seconds*1000-Date.now())); phases.push({phase:`+${seconds/60}min`,at:new Date().toISOString()}); await writeFile(path.join(output,"phases.json"),JSON.stringify(phases,null,2)); }
  if(holdSeconds>1800) await delay(Math.max(0,completed+holdSeconds*1000-Date.now()));
  const events=(await pool.query("SELECT event_type,count(*)::int AS count FROM event_log GROUP BY event_type")).rows;
  const accesses=(await pool.query("SELECT metadata_json->>'geo_source' AS source,count(*)::int AS count FROM access_log GROUP BY 1")).rows;
  // A separate API-only probe attributes reads to this DTO, excluding the Web root notice consumer.
  // It runs after the memory checkpoints; its extra event is excluded from burst event counts above.
  let homepageDiagnostic;
  if (!args.includes("--no-sampling")) {
    const samplesFile=path.join(output,apiSamples[0]);
    const last=async()=>JSON.parse((await readFile(samplesFile,"utf8")).trim().split("\n").at(-1));
    const before=await last();
    const response=await fetch(apiOrigin+"/api/homepage",{headers:{authorization:"Bearer "+"c".repeat(64),"x-forwarded-host":new URL(webOrigin).host,"x-forwarded-proto":"http","x-forwarded-for":"127.0.0.1"}});
    assert.equal(response.status,200); await response.json(); await delay(2100);
    const after=await last();
    const delta=key=>(after.counters[key]||0)-(before.counters[key]||0);
    const tables=Object.fromEntries(Object.keys(after.tables).map(key=>[key,(after.tables[key]||0)-(before.tables[key]||0)]));
    homepageDiagnostic={separateRequest:true,beforeAt:before.at,afterAt:after.at,queries:delta("queries"),rows:delta("rows"),rowBytes:delta("rowBytes"),objects:delta("objects"),objectBytes:delta("objectBytes"),tables};
    assert.equal(homepageDiagnostic.objects,0);
    for(const table of ["competition_faq","competition_attachment","competition_notice","competition_resource","user"]) assert.equal(tables[table]||0,0,`Homepage unexpectedly read ${table}`);
    assert.ok((tables.hall_of_fame_entry||0)<=1,"Homepage repeated per-person queries");
  }
  await writeFile(path.join(output,"result.json"),JSON.stringify({manifest,phases,events,accesses,homepageDiagnostic},null,2));
  console.log("Completed: "+path.join(output,"result.json"));
} finally {
  for(const child of children) { child.kill(); await new Promise(resolve=>{if(child.exitCode!==null) resolve();else {child.once("exit",resolve);setTimeout(resolve,5000).unref();}}); }
  if(ingress) await new Promise(resolve=>ingress.close(resolve));
  await writeFile(path.join(output,"server-logs.json"),JSON.stringify(logs,null,2));
  await pool.end();
  if(created) await setup.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  await setup.end();
}
