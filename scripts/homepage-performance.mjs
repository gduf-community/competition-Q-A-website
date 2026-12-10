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
import sharp from "sharp";
import { readSafeTimings } from "./public-read-diagnostics.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const option = (key, fallback) => { const index = args.indexOf(key); return index < 0 ? fallback : args[index + 1]; };
const flags = new Set(["--geo", "--no-sampling", "--public-read-stages"]), values = new Set(["--label", "--geo-module", "--api-directory", "--api-source", "--web-directory", "--web-source", "--port", "--hold-seconds", "--awards", "--distribution", "--concurrency", "--requests", "--page"]), seen = new Set();
for (let i = 0; i < args.length; i++) {
  const key = args[i];
  if (seen.has(key) || !flags.has(key) && !values.has(key)) throw new Error("Unknown or duplicate measurement option");
  seen.add(key);
  if (values.has(key) && (!args[++i] || args[i].startsWith("--"))) throw new Error("Missing measurement option value");
}
const awardCount = Number(option("--awards", "10"));
const distribution = option("--distribution", "concentrated");
const workers = Number(option("--concurrency", "8"));
const requestCount = Number(option("--requests", "65"));
const page = option("--page", "legacy-home");
if (![0, 10, 50, 200, 1000].includes(awardCount) || !["concentrated", "distributed"].includes(distribution) ||
    ![1, 5, 8, 10, 20].includes(workers) || !Number.isInteger(requestCount) || requestCount < Math.max(5, workers) || requestCount > 100 ||
    !["legacy-home", "/", "/awards", "/competitions"].includes(page)) throw new Error("Invalid finite public-read fixture or load budget");
const label = option("--label", "baseline");
if (!/^[a-z0-9-]{1,64}$/.test(label)) throw new Error("Use a simple unique measurement label");
const output = path.join(root, "build", "performance", label);
try { if ((await readdir(output)).length) throw new Error("Measurement label already exists; use a fresh label"); }
catch (error) { if (error.code !== "ENOENT") throw error; }
await mkdir(output, { recursive: true });
const preload = pathToFileURL(path.join(root, "scripts", "performance-sampler.mjs")).href;
const git = (cwd, ...parameters) => execFileSync("git", parameters, { cwd, encoding: "utf8", windowsHide: true }).trim();

if (args.includes("--geo")) {
  // One cold process per source; reusing a process would contaminate first-load attribution.
  const moduleUrl=pathToFileURL(path.resolve(option("--geo-module",path.join(root,"src/lib/security/situation-geo.ts")))).href;
  for (const source of ["local", "cidr", "builtin", "header", "fallback", "city-policy", "city-isp"]) {
    const code = `const imported=await import(${JSON.stringify(moduleUrl)}); const {resolveSituationGeo}=imported.default || imported;
      const source=${JSON.stringify(source)};
      const headers=source==='header'?new Headers({'x-geo-country':'CN','x-geo-province':'GD'}):undefined;
      const ip={local:'127.0.0.1',cidr:'192.0.2.4',builtin:'112.96.0.1',header:'9.9.9.9',fallback:'9.9.9.9','city-policy':'1.2.3.4','city-isp':'1.2.3.4'}[source];
      const before=process.memoryUsage(); const cold=resolveSituationGeo({ip,headers,includeIsp:source!=='city-policy'});
      const first=process.memoryUsage(); const hot=resolveSituationGeo({ip,headers,includeIsp:source!=='city-policy'});
      console.log(JSON.stringify({source,before,first,hot:process.memoryUsage(),location:cold,hotSame:JSON.stringify(cold)===JSON.stringify(hot)}));`;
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
const webSource = path.resolve(option("--web-source", webDirectory));
let webRuntimeManifest;
try { webRuntimeManifest = JSON.parse(await readFile(path.join(webDirectory,"runtime-manifest.json"),"utf8")); }
catch(error) { if(error.code!=="ENOENT") throw error; }
if(webRuntimeManifest) {
  if(!args.includes("--web-source")||webRuntimeManifest.unit!=="web"||webRuntimeManifest.repository!=="gduf-community/ai-data-competitions-ui"||!/^[a-f0-9]{40}$/.test(webRuntimeManifest.sha)||webRuntimeManifest.server!=="server.js")throw new Error("Invalid frozen Web runtime identity or missing source checkout");
  const archiveHash=createHash("sha256").update(await readFile(path.join(webDirectory,"runtime.tar.gz"))).digest("hex");
  if(archiveHash!==webRuntimeManifest.payloadSha256)throw new Error("Frozen Web runtime archive digest differs");
}
const port = Number(option("--port", "56583"));
const holdSeconds = Number(option("--hold-seconds", "1800"));
if (!Number.isInteger(port) || port < 1024 || port > 65000 || !Number.isFinite(holdSeconds) || holdSeconds < 0 || holdSeconds > 1800) throw new Error("Invalid port or hold interval");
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
  `INSERT INTO award_certificate(id,user_id,competition_id,competition_title,image_url,status,show_on_homepage,award_year)
    SELECT md5('perf-award-'||n)::uuid,(SELECT id FROM "user" ORDER BY id LIMIT 1),
      md5('perf-competition-'||${distribution === "concentrated" ? "1" : "((n-1)%12+1)"})::uuid::text,'合成比赛',
      '/api/uploads?key=uploads/public/award/'||md5('perf-competition-'||${distribution === "concentrated" ? "1" : "((n-1)%12+1)"})::uuid::text||'/fixture-'||n||'.png','approved',true,2026
    FROM generate_series(1,${awardCount}) n`,
];
function start(role, arguments_, cwd, environment) {
  const child = spawn(process.execPath, [...(args.includes("--no-sampling")?[]:["--import",preload]), ...arguments_], { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...environment, PERF_SAMPLE_DIR: output, PERF_ROLE: role } });
  children.push(child);
  child.stdout.on("data", data => logs.push({role, text:String(data)}));
  child.stderr.on("data", data => logs.push({role, text:String(data)}));
  return child;
}
const percentile = (values, fraction) => values.length ? values.toSorted((a,b) => a-b)[Math.max(0, Math.ceil(values.length * fraction) - 1)] : null;
const requests = [], stageEvidence = [];
async function request(pathname, phase) {
  const start = performance.now(), row = {phase, path:pathname, status:null, headersMs:null, bytes:0, failure:null};
  try {
    const response = await fetch(webOrigin + pathname, {headers:{accept:"text/html"}, redirect:"manual", signal:AbortSignal.timeout(15000)});
    row.status=response.status; row.headersMs=performance.now()-start;
    const chunks=[];
    if(response.body) for await(const chunk of response.body) {
      row.bytes+=chunk.byteLength;
      if(row.bytes>16*1024*1024) throw new Error("response-limit");
      chunks.push(chunk);
    }
    if(response.status===200 && pathname==="/") {
      const body=Buffer.concat(chunks).toString("utf8");
      if(!body.includes("合成比赛")||!body.includes("合成人物")) row.failure="fixture-mismatch";
    }
  } catch(error) { row.failure=error.name==="TimeoutError"?"timeout":error.message==="response-limit"?"response-limit":"request-failed"; }
  row.ms=performance.now()-start; requests.push(row);
}
async function burst(phase) {
  // The original 12 non-home paths, order and arrival times are unavailable.
  // Defaults retain the disclosed 53 / + 12 /competitions trace; explicit page/budget selects an isolated public-read case.
  const paths = Array.from({length:requestCount},(_,index)=>page === "legacy-home" ? index < Math.ceil(requestCount * 53 / 65) ? "/" : "/competitions" : page);
  let next = 0;
  const startedAt = new Date().toISOString();
  await Promise.all(Array.from({length:workers},async()=>{ while(next<paths.length) await request(paths[next++],phase); }));
  const rows=requests.filter(row=>row.phase===phase);
  const homes=rows.filter(row=>row.path==="/");
  return {phase,startedAt,completedAt:new Date().toISOString(),count:rows.length,home:rows.filter(row=>row.path==="/").length,
    p50Ms:percentile(rows.map(row=>row.ms),0.5),p95Ms:rows.length >= 20 ? percentile(rows.map(row=>row.ms),0.95) : null,homeP50Ms:percentile(homes.map(row=>row.ms),0.5),homeP95Ms:homes.length >= 20 ? percentile(homes.map(row=>row.ms),0.95) : null,failed:rows.filter(row=>row.status!==200||row.failure).length};
}
try {
  const apiBuildId=(await readFile(path.join(apiBuildDirectory,".next/BUILD_ID"),"utf8")).trim();
  const webBuildId=(await readFile(path.join(webDirectory,".next/BUILD_ID"),"utf8")).trim();
  await setup.query(`CREATE DATABASE "${databaseName}"`); created=true;
  for (const file of (await readdir(path.join(root,"src/lib/db/migrations"))).filter(name=>name.endsWith(".sql")).sort()) await pool.query(await readFile(path.join(root,"src/lib/db/migrations",file),"utf8"));
  for (const statement of fixtures) await pool.query(statement);
  const actualRows = (await pool.query("SELECT count(*)::int AS awards,count(DISTINCT competition_id)::int AS buckets FROM award_certificate")).rows[0];
  assert.equal(actualRows.awards,awardCount);
  assert.equal(actualRows.buckets,awardCount===0?0:distribution==="concentrated"?1:Math.min(12,awardCount));
  await mkdir(storage,{recursive:true});
  const image = await sharp({ create: { width: 160, height: 100, channels: 3, background: "#607080" } }).png().toBuffer();
  for (let n = 1; n <= awardCount; n++) {
    const bucket = createHash("md5").update("perf-competition-" + (distribution === "concentrated" ? 1 : (n - 1) % 12 + 1)).digest("hex").replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");
    const file = path.join(storage, "public", "award", bucket, `fixture-${n}.png`);
    await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, image);
  }
  const common={...process.env,NODE_ENV:"production",NEXT_TELEMETRY_DISABLED:"1",HOSTNAME:"127.0.0.1",WEB_TRUSTED_ORIGIN:webOrigin,
    API_SERVICE_TOKEN:"c".repeat(64),UPSTASH_REDIS_REST_URL:"",UPSTASH_REDIS_REST_TOKEN:""};
  start("api",[apiServer],apiBuildDirectory,{...common,PORT:String(port),DATABASE_URL:databaseUrl.toString(),PG_SSL:"false",PG_POOL_MAX:"10",
    AUTH_SECRET:"performance-synthetic-secret-32-characters",AUTH_URL:webOrigin,NEXT_PUBLIC_APP_URL:webOrigin,PERSONAL_DATA_ENCRYPTION_KEY:"performance-synthetic-key",MVP_ALLOW_ENV_SESSION_FALLBACK:"false",UPLOAD_STORAGE_DRIVER:"local",UPLOAD_LOCAL_DIR:storage});
  const webEnv=Object.fromEntries(["PATH","SystemRoot","ComSpec","TEMP","TMP","USERPROFILE"].filter(key=>process.env[key]).map(key=>[key,process.env[key]]));
  start("web",webRuntimeManifest?[path.join(webDirectory,webRuntimeManifest.server)]:[path.join(webDirectory,"node_modules/next/dist/bin/next"),"start","--hostname","127.0.0.1","--port",String(port+1)],webDirectory,{...webEnv,NODE_ENV:"production",PORT:String(port+1),HOSTNAME:"127.0.0.1",NEXT_TELEMETRY_DISABLED:"1",API_ORIGIN:apiOrigin,API_SERVICE_TOKEN:"c".repeat(64),WEB_RELEASE_MODE:"public",WEB_TRUSTED_ORIGIN:webOrigin,WEB_CLIENT_IP_HEADER:"x-real-ip"});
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
  const manifest={label,apiSha:runtimeManifest?.sha ?? null,apiCheckoutSha:checkoutSha,apiDirty:git(apiSource,"status","--porcelain"),runtime:runtimeManifest ?? null,webSha:webRuntimeManifest?.sha??git(webSource,"rev-parse","HEAD"),webCheckoutSha:git(webSource,"rev-parse","HEAD"),webDirty:git(webSource,"status","--porcelain"),webRuntime:webRuntimeManifest??null,apiBuildId,webBuildId,node:process.version,next:JSON.parse(await readFile(path.join(apiSource,"package.json"),"utf8")).dependencies.next,webNext:JSON.parse(await readFile(path.join(webSource,"package.json"),"utf8")).dependencies.next,
    fixtureHash:createHash("sha256").update(JSON.stringify(fixtures)).digest("hex"),fixture:{competitions:12,activePeople:120,awards:awardCount,distribution,actualRows,imageBytes:image.length,imageDimensions:[160,100]},units:"bytes; MiB=bytes/1048576; external includes arrayBuffers; RSS is independent",
    processes:children.map(child=>child.pid),machine:{cpu:cpus()[0].model,logicalCpus:cpus().length,totalMemory:totalmem()},poolMax:10,storage:"local synthetic",arrival:`${workers} workers, ${requestCount} requests per burst, no imposed pacing`,page,identity:"anonymous; loopback geo",originalTraceAvailable:false,sampling:!args.includes("--no-sampling"),holdSeconds,cachePhases:"cold is the first mixed burst in fresh processes; warm is the subsequent burst, not independent cold samples",runtimeIdentity:{api:runtimeManifest?"archive digest verified":"checkout reported; build source unverified",web:webRuntimeManifest?"archive digest verified":"checkout reported; build source unverified"},resourceBoundary:"local process metrics; no cgroup/MemoryHigh/PSI or production quota claim",objectCounterCoverage:"preload counts fs.readFile/readFileSync only; FileHandle, ReadStream and S3 body reads are not counted"};
  await writeFile(path.join(output,"manifest.json"),JSON.stringify(manifest,null,2));
  await delay(1100);
  const phases=[{phase:"before",at:new Date().toISOString()},await burst("cold")];
  await delay(1100);
  phases.push(await burst("warm"));
  await delay(1100);
  if(args.includes("--public-read-stages")) {
    const startedAt=new Date().toISOString(), jsonDirectory=path.join(output,"json");
    const child=start("json-sampler",[path.join(root,"scripts/public-read-diagnostics.mjs"),"--api-origin",apiOrigin,"--web-origin",webOrigin,"--web-sha",manifest.webSha,"--samples","5","--concurrency","1","--label",label,"--output",jsonDirectory],root,{...webEnv,API_SERVICE_TOKEN:"c".repeat(64)});
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{child.kill();reject(new Error("JSON sampler deadline"));},400000);
      child.once("error",()=>{clearTimeout(timer);reject(new Error("JSON sampler unavailable"));});
      child.once("exit",code=>{clearTimeout(timer);if(code===0)resolve();else reject(new Error("JSON sampler failed"));});
    });
    const diagnostic=JSON.parse(await readFile(path.join(jsonDirectory,"samples.json"),"utf8"));
    stageEvidence.push({stage:"api-json",startedAt,completedAt:new Date().toISOString(),samplesFile:"json/samples.json",summary:diagnostic.summary});
    const dto=await fetch(apiOrigin+"/api/awards",{headers:{authorization:"Bearer "+"c".repeat(64),"x-forwarded-host":new URL(webOrigin).host,"x-forwarded-proto":"http","x-forwarded-for":"127.0.0.1"},signal:AbortSignal.timeout(15000)});
    if(dto.status!==200) throw new Error("Fixture list unavailable");
    const data=await dto.json(); assert.equal(data.awards.length,awardCount);
    const assets=[...new Set(data.awards.map(row=>row.imageUrl))].slice(0,5), rows=[];
    for(let imageIndex=0;imageIndex<assets.length;imageIndex++) {
      const url=new URL(assets[imageIndex],webOrigin);
      if(url.origin!==webOrigin||url.pathname!=="/api/portal/assets") throw new Error("Unexpected fixture asset path");
      let etag=null;
      for(let sample=0;sample<5;sample++) {
        const started=performance.now(), row={imageIndex,sample,status:null,headersMs:null,decodedBodyBytes:0,failure:null};
        try {
          const response=await fetch(url,{redirect:"manual",headers:etag?{"if-none-match":etag}:{},signal:AbortSignal.timeout(15000)});
          row.status=response.status;row.headersMs=performance.now()-started;row.serverTiming=readSafeTimings(response.headers.get("server-timing"));
          const body=Buffer.from(await response.arrayBuffer());row.decodedBodyBytes=body.length;
          row.conditional=etag!==null;row.contentVerified=response.status===304?body.length===0:response.status===200&&body.equals(image);
          etag=response.headers.get("etag");
          if(!row.contentVerified)row.failure="unexpected-response";
        }catch{row.failure="request-failed";}
        row.totalMs=performance.now()-started;rows.push(row);
      }
    }
    stageEvidence.push({stage:"web-image-http",scope:"at most five fixture images, first unconditional then conditional GET; no browser discovery or paint",rows});
    if(diagnostic.summary.some(row=>row.serverOrTransportFailures)||rows.some(row=>row.failure))process.exitCode=1;
    await writeFile(path.join(output,"stages.json"),JSON.stringify(stageEvidence,null,2));
    await delay(1100);
  }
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
  if(requests.some(row=>row.status!==200||row.failure)) process.exitCode=1;
} finally {
  for(const child of children) { child.kill(); await new Promise(resolve=>{if(child.exitCode!==null) resolve();else {child.once("exit",resolve);setTimeout(resolve,5000).unref();}}); }
  if(ingress) await new Promise(resolve=>ingress.close(resolve));
  await writeFile(path.join(output,"requests.json"),JSON.stringify(requests,null,2));
  await writeFile(path.join(output,"stages.json"),JSON.stringify(stageEvidence,null,2));
  await writeFile(path.join(output,"server-logs.json"),JSON.stringify(logs,null,2));
  await pool.end();
  if(created) await setup.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  await setup.end();
}
