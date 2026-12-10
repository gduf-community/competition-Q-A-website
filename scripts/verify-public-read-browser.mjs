import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';

if(process.argv.includes('--help')){console.log('Set loopback *_test TEST_DATABASE_URL, absolute TEST_WEB_DIRECTORY and TEST_BROWSER_EXECUTABLE; optional absolute PUBLIC_READ_OUTPUT, TEST_HTTP_PORT (55451), PUBLIC_READ_EXPECT_BFF (true/false), PUBLIC_READ_RATE_PROBE (true/false). Browser default:40 paced contexts. Optional PUBLIC_READ_AWARD_COUNT=0/10/50/200/1000 plus PUBLIC_READ_DISTRIBUTION=concentrated/distributed seeds an owned finite scale fixture, uses isolated loopback client IPs and samples actual API/Web resources. PUBLIC_READ_REPEATS=1..5 (default5) selects repeats per viewport/identity/network group. Rate mode remains separate130requests plus actual-window recovery. Optional PUBLIC_READ_FAULT_MODE selects gate403/gate502/gate503/gate504/gateTimeout/data502/data503/data504/dataTimeout/notices503/asset503/storage503/noticeStorage503/offline/restart/dbMissing/slowQuery/poolWait/apiConcurrency, requires absolute frozen TEST_PUBLIC_READ_API_RUNTIME, and cannot combine with scale/rate mode. Faults use two viewports/two identities/1..5 repeats, unchanged application guards and bounded local controls. Build both clean checkouts first.');process.exit(0);}
const api=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const web=process.env.TEST_WEB_DIRECTORY,executable=process.env.TEST_BROWSER_EXECUTABLE;
const invalid='Require explicit loopback *_test TEST_DATABASE_URL, absolute TEST_WEB_DIRECTORY/TEST_BROWSER_EXECUTABLE, valid bounded port and boolean measurement options.';
let databaseUrl;try{databaseUrl=new URL(process.env.TEST_DATABASE_URL??'');}catch{throw Error(invalid);}
const port=Number(process.env.TEST_HTTP_PORT??55451);
const faultMode=process.env.PUBLIC_READ_FAULT_MODE??null,faultRuntime=process.env.TEST_PUBLIC_READ_API_RUNTIME;
const faultModes=['gate403','gate502','gate503','gate504','gateTimeout','data502','data503','data504','dataTimeout','notices503','asset503','storage503','noticeStorage503','offline','restart','dbMissing','slowQuery','poolWait','apiConcurrency'];
const matrixMode=process.env.PUBLIC_READ_AWARD_COUNT!==undefined;
const awardCount=matrixMode?Number(process.env.PUBLIC_READ_AWARD_COUNT):null;
const distribution=process.env.PUBLIC_READ_DISTRIBUTION??'concentrated',repetitions=Number(process.env.PUBLIC_READ_REPEATS??5);
if(matrixMode&&(!/^(0|10|50|200|1000)$/.test(process.env.PUBLIC_READ_AWARD_COUNT)||![0,10,50,200,1000].includes(awardCount))||!['concentrated','distributed'].includes(distribution)||!Number.isInteger(repetitions)||repetitions<1||repetitions>5||!matrixMode&&process.env.PUBLIC_READ_DISTRIBUTION!==undefined||matrixMode&&process.env.PUBLIC_READ_RATE_PROBE==='true')throw Error(invalid);
if(process.argv.length>2||!web||!path.isAbsolute(web)||!executable||!path.isAbsolute(executable)||!['postgres:','postgresql:'].includes(databaseUrl.protocol)||!['127.0.0.1','localhost','[::1]'].includes(databaseUrl.hostname)||!/^\/[a-z0-9_]+_test$/.test(databaseUrl.pathname)||databaseUrl.search||databaseUrl.hash||!Number.isInteger(port)||port<1024||port>64990||[process.env.PUBLIC_READ_EXPECT_BFF,process.env.PUBLIC_READ_RATE_PROBE].some(value=>value!==undefined&&!['true','false'].includes(value)))throw Error(invalid);
if(faultMode!==null&&(!faultModes.includes(faultMode)||matrixMode||process.env.PUBLIC_READ_RATE_PROBE==='true'||!faultRuntime||!path.isAbsolute(faultRuntime))||!faultMode&&faultRuntime)throw Error(invalid);
let faultManifest=null;if(faultMode){try{faultManifest=JSON.parse(await readFile(path.join(faultRuntime,'runtime-manifest.json'),'utf8'));if(faultManifest.unit!=='api'||faultManifest.repository!=='gduf-community/competition-Q-A-website'||faultManifest.server!=='build/api/server.js'||!/^[a-f0-9]{40}$/.test(faultManifest.sha)||createHash('sha256').update(await readFile(path.join(faultRuntime,'runtime.tar.gz'))).digest('hex')!==faultManifest.payloadSha256)throw Error(invalid);}catch{throw Error(invalid);}}
const output=process.env.PUBLIC_READ_OUTPUT??path.join(api,'.verification/public-read-browser',randomUUID());if(!path.isAbsolute(output))throw Error(invalid);
const expectBff=process.env.PUBLIC_READ_EXPECT_BFF!=='false',rateProbe=process.env.PUBLIC_READ_RATE_PROBE==='true';
const {chromium}=createRequire(path.join(web,'package.json'))('playwright-core');
const {Pool}=createRequire(path.join(api,'package.json'))('pg');
const git=(directory,...args)=>execFileSync('git',args,{cwd:directory,windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
assert.equal(git(api,'status','--porcelain'),'');assert.equal(git(web,'status','--porcelain'),'');
let packaged;try{packaged=JSON.parse(await readFile(path.join(api,'build/release/runtime-manifest.json'),'utf8'));assert.equal(packaged.unit,'api');assert.match(packaged.sha,/^[a-f0-9]{40}$/);}catch(error){if(error.code!=='ENOENT')throw error;}
const revisions={tool:git(api,'rev-parse','HEAD'),backendCheckout:git(api,'rev-parse','HEAD'),backendPackagedSource:faultManifest?.sha??packaged?.sha??null,web:git(web,'rev-parse','HEAD')};
const buildIds={backend:(await readFile(faultMode?path.join(faultRuntime,'build/api/.next/BUILD_ID'):path.join(api,'build/api/.next/BUILD_ID'),'utf8')).trim(),web:(await readFile(path.join(web,'.next/BUILD_ID'),'utf8')).trim()};
await mkdir(path.dirname(output),{recursive:true});await mkdir(output);
await writeFile(path.join(output,'manifest.json'),JSON.stringify({revisions,buildIds,node:process.version,expectBff,rateProbe,matrixMode,faultMode,faultManifest,awardCount,distribution,repetitions,minBrowserCaseIntervalMs:faultMode?null:3000,startedAt:new Date().toISOString(),scope:'Build IDs/checkouts and optional packaging identity are distinct. Paired current local builds; selected finite synthetic fixture is recorded separately. No production runtime identity claim.'},null,2));
const faultFile=path.join(output,'fault-control.json');if(faultMode)await writeFile(faultFile,JSON.stringify({mode:'healthy',id:0}));
const fixture=path.join(output,'fixture.json'),done=path.join(output,'done'),origin='http://127.0.0.1:'+String(port+1);
const child=spawn(process.execPath,['--import','tsx','--test','--test-name-pattern','^public image DTOs normalize legacy origins, serve source bytes and reject stale versions$','tests/runtime/security-http.test.ts'],{
  cwd:api,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,TEST_DATABASE_URL:databaseUrl.toString(),TEST_WEB_DIRECTORY:web,TEST_HTTP_PORT:String(port),TEST_BROWSER_DONE_FILE:done,TEST_BROWSER_FIXTURE_FILE:fixture,...((matrixMode||faultMode)?{TEST_PUBLIC_READ_SAMPLE_DIRECTORY:output}:{}),...(faultMode?{TEST_PUBLIC_READ_FAULT_FILE:faultFile,TEST_PUBLIC_READ_API_RUNTIME:faultRuntime,TEST_PUBLIC_READ_API_SHA:faultManifest.sha,...(faultMode==='poolWait'?{PG_POOL_MAX:'1'}:{})}:{})},
});
let log='',browser,pool,activeCase=null,fixtureProfile=null;
for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{log+=chunk;});
const exited=new Promise(resolve=>{child.once('error',error=>resolve({error:String(error)}));child.once('exit',code=>resolve({code}));});
const results=[];let faultRowsCompleted=0;
const header=(headers,name)=>Object.entries(headers).find(([key])=>key.toLowerCase()===name)?.[1]??null;
async function capture(page){
  return page.evaluate(async()=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const nav=performance.getEntriesByType('navigation')[0],m=window.__publicReadMetrics;
    const resources=performance.getEntriesByType('resource');
    const lcp=m.lcp,resource=lcp?.url?resources.find(entry=>entry.name===lcp.url):null;
    const ttfb=nav.responseStart,requestStart=resource?.requestStart??ttfb,responseEnd=resource?.responseEnd??ttfb;
    return {observedThroughMs:performance.now(),navigation:{responseStart:nav.responseStart,responseEnd:nav.responseEnd,domContentLoaded:nav.domContentLoadedEventEnd,loadEnd:nav.loadEventEnd},
      lcp:lcp?{time:lcp.time,tag:lcp.tag,size:lcp.size,ttfb,resourceLoadDelay:requestStart-ttfb,resourceLoadDuration:responseEnd-requestStart,renderDelay:lcp.time-responseEnd}:null,
      layoutShiftSum:m.cls,cls:(()=>{let peak=0,total=0,start=-Infinity,last=-Infinity;for(const shift of m.shifts){if(shift.time-last>=1000||shift.time-start>=5000){start=shift.time;total=shift.value;}else total+=shift.value;last=shift.time;peak=Math.max(peak,total);}return peak;})(),shifts:m.shifts,longTasks:m.longTasks,events:m.events,labInteractionCandidateMs:m.events.length?Math.max(...m.events.map(event=>event.duration)):null,
      resourceCount:resources.length,transferBytes:resources.reduce((sum,item)=>sum+item.transferSize,0),images:resources.filter(item=>item.name.includes('/api/portal/assets?')).map(item=>({startTime:item.startTime,requestStart:item.requestStart,responseStart:item.responseStart,responseEnd:item.responseEnd,transferSize:item.transferSize,encodedBodySize:item.encodedBodySize,decodedBodySize:item.decodedBodySize})),unsupported:m.unsupported};
  });
}
async function runFaultProbe(data){
  const fixtureDb=new URL(databaseUrl);fixtureDb.pathname='/'+data.databaseName;pool=new Pool({connectionString:fixtureDb.toString()});
  assert.equal(data.runtime.sha,faultManifest.sha);assert.equal(data.runtime.payloadSha256,faultManifest.payloadSha256);
  assert.ok(path.isAbsolute(data.storageRoot));assert.equal(path.dirname(path.resolve(data.storageRoot)),path.resolve(tmpdir()));assert.ok(path.basename(data.storageRoot).startsWith('competition-http-storage-'));
  const notice=randomUUID(),noticeKey='uploads/private/rich_text/notice-'+notice+'/content.html';
  await mkdir(path.dirname(path.join(data.storageRoot,noticeKey.slice(8))),{recursive:true});await writeFile(path.join(data.storageRoot,noticeKey.slice(8)),'<p><strong>synthetic-rich-notice</strong></p>');
  await pool.query("INSERT INTO competition_notice(id,title,content,content_storage_key,status,delivery_scope,published_at) VALUES($1,'synthetic-fault-notice','synthetic-fallback-notice',$2,'published','global',now())",[notice,noticeKey]);
  const control=async(mode,id)=>{await writeFile(faultFile+'.next',JSON.stringify({mode,id}));for(let attempt=0;;attempt++){try{await rename(faultFile+'.next',faultFile);break;}catch(error){if(!['EPERM','EBUSY'].includes(error.code)||attempt>=49)throw error;await delay(10);}}};
  const safeId=value=>/^[a-f0-9-]{36}$/.test(value??'')?value:null;
  const apiHeaders={authorization:'Bearer '+'c'.repeat(64),'x-forwarded-host':new URL(origin).host,'x-forwarded-proto':'http','x-forwarded-for':'127.0.0.1'};
  const apiRead=async(route)=>{const start=performance.now(),r=await fetch('http://127.0.0.1:'+port+route,{headers:apiHeaders,signal:AbortSignal.timeout(25000)});const body=await r.text();assert.ok(Buffer.byteLength(body)<=16*1024*1024);return {status:r.status,requestId:safeId(r.headers.get('x-request-id')),cacheControl:r.headers.get('cache-control'),ms:performance.now()-start,json:r.headers.get('content-type')?.includes('json')?JSON.parse(body):null};};
  browser=await chromium.launch({headless:true,executablePath:executable});
  await writeFile(path.join(output,'browser.json'),JSON.stringify({version:browser.version(),launchedAt:new Date().toISOString()}));
  const loginContext=await browser.newContext(),login=await loginContext.newPage();
  await login.goto(origin+'/sign-in');await login.getByLabel('邮箱',{exact:true}).fill('browser-admin@example.invalid');await login.locator('input[name="password"]').fill('synthetic-browser-password-99');
  await login.getByRole('button',{name:'登录',exact:true}).click();await login.waitForURL(url=>!url.pathname.includes('sign-in'));
  const authenticated=await loginContext.storageState();await loginContext.close();
  const rows=[];
  if(faultMode==='apiConcurrency'){
    const {parseDiagnosticOptions,runDiagnostics,readSafeTimings}=await import('./public-read-diagnostics.mjs');
    const owner=(await pool.query('SELECT a.competition_id,coalesce(a.award_year,c.competition_year) AS year FROM award_certificate a JOIN competition c ON c.id::text=a.competition_id WHERE a.id=$1',[data.award])).rows[0];assert.ok(owner);
    const oldToken=process.env.API_SERVICE_TOKEN,oldCookie=process.env.DIAGNOSTIC_COOKIE;
    try{
      process.env.API_SERVICE_TOKEN='c'.repeat(64);
      for(const loggedIn of [false,true])for(const concurrency of [1,5,10,20]){
        const cookie=loggedIn?authenticated.cookies.map(item=>item.name+'='+item.value).join('; '):null;
        if(cookie)process.env.DIAGNOSTIC_COOKIE=cookie;else delete process.env.DIAGNOSTIC_COOKIE;
        const label=(loggedIn?'member':'anonymous')+'-c'+concurrency;
        const options=parseDiagnosticOptions(['--api-origin','http://127.0.0.1:'+port,'--web-origin',origin,'--web-sha',revisions.web,'--samples','20','--concurrency',String(concurrency),'--label',label,'--output',path.join(output,label)]);
        const measured=await runDiagnostics(options);assert.ok(measured.rows.every(row=>!row.failure&&row.status===(row.endpoint==='/api/web/access'?204:row.endpoint==='/api/me/session'&&!loggedIn?401:200)));
        rows.push({loggedIn,concurrency,source:'existing-five-endpoint-sampler',rows:measured.rows,summary:measured.summary});
        const extra=[];
        for(const [endpoint,route] of [['detail','/api/awards/'+data.award],['competition','/api/awards/years/'+owner.year+'/'+owner.competition_id+'?page=1'],['asset',data.assetUrl]]){
          let next=0;await Promise.all(Array.from({length:concurrency},async()=>{while(next<20){const sample=next++,started=performance.now(),row={endpoint,sample,status:null,headersMs:null,totalMs:null,bytes:0};try{
            const r=await fetch('http://127.0.0.1:'+port+route,{headers:{...apiHeaders,'x-forwarded-for':'127.3.0.'+String(rows.length),...(cookie?{cookie}:{})},signal:AbortSignal.timeout(15000),redirect:'manual'});row.headersMs=performance.now()-started;row.status=r.status;row.requestId=safeId(r.headers.get('x-request-id'));row.serverTiming=readSafeTimings(r.headers.get('server-timing'));
            for await(const chunk of r.body){row.bytes+=chunk.byteLength;if(row.bytes>16*1024*1024)throw Error('response-limit');}
          }catch(error){row.failure=error.name==='TimeoutError'?'timeout':'request-failed';}finally{row.totalMs=performance.now()-started;extra.push(row);}}}));
        }
        await writeFile(path.join(output,label,'extra-samples.json'),JSON.stringify(extra,null,2));assert.ok(extra.every(row=>!row.failure&&row.status===200));rows.at(-1).extra=extra;faultRowsCompleted=rows.length;
        await writeFile(path.join(output,'fault-progress.json'),JSON.stringify(rows,null,2));console.log(JSON.stringify({apiCompleted:label,requests:measured.rows.length+extra.length}));
      }
    }finally{if(oldToken===undefined)delete process.env.API_SERVICE_TOKEN;else process.env.API_SERVICE_TOKEN=oldToken;if(oldCookie===undefined)delete process.env.DIAGNOSTIC_COOKIE;else process.env.DIAGNOSTIC_COOKIE=oldCookie;}
  }else{
    for(const viewport of [{width:390,height:844},{width:1440,height:900}])for(const loggedIn of [false,true])for(let repeat=0;repeat<repetitions;repeat++){
      const id=rows.length+1,startedAt=new Date().toISOString(),context=await browser.newContext({viewport,deviceScaleFactor:1,...(loggedIn?{storageState:authenticated}:{}),extraHTTPHeaders:{'x-test-client-ip':'127.2.0.'+id}}),page=await context.newPage();page.setDefaultTimeout(30000);
      const errors=[];page.on('pageerror',error=>errors.push(error.name));
      let held=null,releaseTimer=null,blocker=null,renamed=false;const probes=[];let blockedState=null;
      const browserRead=route=>page.evaluate(async route=>{const started=performance.now(),r=await fetch(route,{cache:'no-store'});const body=await r.arrayBuffer();let json=null;if(r.headers.get('content-type')?.includes('json'))try{json=JSON.parse(new TextDecoder().decode(body));}catch{}return {status:r.status,requestId:r.headers.get('x-request-id'),cacheControl:r.headers.get('cache-control'),bytes:body.byteLength,ms:performance.now()-started,json};},route);
      const tidy=row=>({status:row.status,requestId:safeId(row.requestId),cacheControl:row.cacheControl,ms:row.ms,...(row.bytes!==undefined?{bytes:row.bytes}:{})});
      try{
        await control('healthy',id);assert.equal((await page.goto(origin+'/awards')).status(),200);await page.locator('main a[href^="/awards/year/"]').first().waitFor();
        const identity=(await browserRead('/api/me/session')).status;assert.equal(identity,loggedIn?200:401);
        if(faultMode==='dbMissing'){
          await pool.query('ALTER TABLE award_certificate RENAME TO diagnostic_unavailable_award');renamed=true;
          for(const route of ['/api/awards','/api/homepage','/api/awards/'+data.award]){const probe=await apiRead(route);assert.equal(probe.status,500);assert.ok(probe.requestId);assert.match(probe.cacheControl,/no-store/);probes.push(tidy(probe));}
        }else if(['slowQuery','poolWait'].includes(faultMode)){
          held=await pool.connect();await held.query('BEGIN');await held.query('LOCK TABLE award_certificate IN ACCESS EXCLUSIVE MODE');
          if(faultMode==='poolWait'){blocker=apiRead('/api/awards/years');await delay(150);}
          releaseTimer=setTimeout(()=>{releaseTimer=null;held.query('ROLLBACK').catch(()=>{});},16000);
        }else await control(faultMode,id);
        const started=performance.now();
        let failure;
        if(['asset503','storage503','noticeStorage503','notices503'].includes(faultMode)){
          const probe=await browserRead(faultMode.includes('notice')||faultMode==='noticeStorage503'?'/api/notices/published?limit=4':data.assetUrl);
          if(faultMode==='noticeStorage503'){assert.equal(probe.status,200);const item=probe.json.notices.find(row=>row.id===notice);assert.ok(item);assert.ok(item.content.includes('synthetic-fallback-notice'));assert.ok(!item.content.includes('synthetic-rich-notice'));failure={...tidy(probe),sameNotice:true,fallbackPlainText:true};}
          else{assert.equal(probe.status,503);assert.match(probe.cacheControl,/no-store/);failure=tidy(probe);}
          assert.equal((await page.reload()).status(),200);await page.locator('main a[href^="/awards/year/"]').first().waitFor();
        }else{
          const navigation=page.goto(origin+'/awards',{timeout:35000,waitUntil:'domcontentloaded'});
          if(held){await delay(350);const state=await pool.query("SELECT wait_event_type,wait_event,state FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid() AND wait_event_type='Lock'",[data.databaseName]);blockedState=state.rows;assert.ok(blockedState.length);}
          const response=await navigation;
          if(faultMode==='gate403'){await page.waitForURL(url=>url.pathname==='/errors/forbidden');const redirects=[];for(let request=response.request().redirectedFrom();request;request=request.redirectedFrom())redirects.push((await request.response()).status());assert.ok(redirects.includes(307));failure={status:response.status(),forbiddenRedirect:true,redirectStatuses:redirects};}
          else if(faultMode.startsWith('gate')||['offline','restart','poolWait'].includes(faultMode)){assert.equal(response.status(),503);assert.match(response.headers()['cache-control'],/no-store/);assert.ok((await page.locator('body').innerText()).includes('服务暂不可用'));failure={status:response.status(),privateNoStore:true};}
          else{await page.getByRole('heading',{name:'荣誉数据暂时无法加载',exact:true}).waitFor();assert.equal(await page.locator('main a[href^="/awards/year/"]').count(),0);failure={status:response.status(),errorBoundary:true,falseEmpty:false};}
          failure.ms=performance.now()-started;
        }
        if(repeat===0)await page.screenshot({path:path.join(output,'fault-'+viewport.width+'-'+loggedIn+'.png'),fullPage:true});
        if(renamed){await pool.query('ALTER TABLE diagnostic_unavailable_award RENAME TO award_certificate');renamed=false;}
        if(held){if(releaseTimer){clearTimeout(releaseTimer);releaseTimer=null;}await held.query('ROLLBACK');held.release();held=null;if(blocker)probes.push(tidy(await blocker));}
        await control('healthy',id);
        if(faultMode==='restart')for(let attempt=0;attempt<100;attempt++){try{if((await apiRead('/api/health')).status===200)break;}catch{}await delay(100);}
        const recoveredAt=performance.now();
        if(['data502','data503','data504','dataTimeout','dbMissing','slowQuery'].includes(faultMode)){await page.getByRole('button',{name:'重新加载',exact:true}).click();await page.locator('main a[href^="/awards/year/"]').first().waitFor();}
        else{assert.equal((await (faultMode==='gate403'?page.goto(origin+'/awards'):page.reload())).status(),200);await page.locator('main a[href^="/awards/year/"]').first().waitFor();}
        const recoveredIdentity=(await browserRead('/api/me/session')).status;assert.equal(recoveredIdentity,identity);
        if(['asset503','storage503'].includes(faultMode)){const recovered=await browserRead(data.assetUrl);assert.equal(recovered.status,200);assert.ok(recovered.bytes>0);probes.push(tidy(recovered));}
        if(faultMode==='noticeStorage503'){const recovered=await browserRead('/api/notices/published?limit=4'),item=recovered.json.notices.find(row=>row.id===notice);assert.equal(recovered.status,200);assert.ok(item.content.includes('synthetic-rich-notice'));probes.push({...tidy(recovered),sameNotice:true,richContentRestored:true});}
        const errorIds=probes.filter(row=>row.status===500).map(row=>row.requestId);let stored=[];
        if(errorIds.length){for(let attempt=0;attempt<30;attempt++){stored=(await pool.query('SELECT request_id,status_code FROM api_error_log WHERE request_id=ANY($1::text[])',[errorIds])).rows;if(stored.length===errorIds.length)break;await delay(100);}assert.equal(stored.length,errorIds.length);}
        const row={mode:faultMode,viewport,loggedIn,repeat,id,startedAt,finishedAt:new Date().toISOString(),identity,recoveredIdentity,failure,recoveryPhaseMs:performance.now()-recoveredAt,recoveryAction:['data502','data503','data504','dataTimeout','dbMissing','slowQuery'].includes(faultMode)?'actual retry button':faultMode==='gate403'?'navigate original requested route':'reload',probes,blockedState,storedErrorIds:stored,errors};rows.push(row);faultRowsCompleted=rows.length;
        await writeFile(path.join(output,'fault-progress.json'),JSON.stringify(rows,null,2));console.log(JSON.stringify({faultMode,completed:rows.length,viewport,loggedIn,repeat,status:failure.status,recovered:true}));
      }finally{
        if(releaseTimer)clearTimeout(releaseTimer);if(renamed)await pool.query('ALTER TABLE diagnostic_unavailable_award RENAME TO award_certificate');if(held){await held.query('ROLLBACK');held.release();}if(blocker)await blocker.catch(()=>{});await control('healthy',id);await context.close();
      }
    }
  }
  await writeFile(path.join(output,'fault-report.json'),JSON.stringify({revisions,buildIds,apiRuntime:faultManifest,mode:faultMode,repetitions,chrome:browser.version(),scope:'Fixed synthetic loopback fixture and real Web/API/PG plus loopback S3 SDK. Two viewports, anonymous/real synthetic login; faults hold all other data constant. Proxy injections have no API-generated error ID. Locks and table rename affect only the fresh owned DB. Existing current permissions, quotas and fail-closed gate run unchanged. Timing includes laboratory overhead and is not a stable-tail, real OSS/host budget or production claim.',rows},null,2));
}

try{
  let data;
  for(let attempt=0;attempt<1200;attempt++){if(child.exitCode!==null)throw Error('HTTP fixture exited early');try{data=JSON.parse(await readFile(fixture,'utf8'));break;}catch{await delay(100);}}
  assert.ok(data);assert.match(data.databaseName,/^http_[a-f0-9]+_test$/);
  if(matrixMode){
    const fixtureDb=new URL(databaseUrl);fixtureDb.pathname='/'+data.databaseName;pool=new Pool({connectionString:fixtureDb.toString()});
    assert.ok(path.isAbsolute(data.storageRoot));assert.equal(path.dirname(path.resolve(data.storageRoot)),path.resolve(tmpdir()));assert.ok(path.basename(data.storageRoot).startsWith('competition-http-storage-'));
    const {rows:[owner]}=await pool.query('SELECT user_id,competition_id FROM award_certificate WHERE id=$1',[data.award]);assert.ok(owner);
    const image=await readFile(path.join(data.storageRoot,'public','award',owner.competition_id,'replacement.png'));
    await pool.query('DELETE FROM award_certificate');
    const bucketCount=awardCount===0?0:distribution==='concentrated'?1:Math.min(12,awardCount),buckets=[owner.competition_id];
    for(let n=1;n<bucketCount;n++){const id=randomUUID();buckets.push(id);await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status,competition_year) VALUES($1::uuid,$1::text,'规模夹具赛事','合成','合成','合成','upcoming',2026)",[id]);}
    await pool.query('UPDATE competition SET competition_year=2026 WHERE id=$1',[owner.competition_id]);
    const ids=[],bucketIds=[],keys=[];
    for(let n=0;n<awardCount;n++){
      const bucket=buckets[n%bucketCount],id=n?randomUUID():data.award,key='uploads/public/award/'+bucket+'/scale-'+n+'.png';ids.push(id);bucketIds.push(bucket);keys.push(key);
      const destination=path.join(data.storageRoot,key.slice('uploads/'.length));await mkdir(path.dirname(destination),{recursive:true});await writeFile(destination,image);
    }
    if(awardCount)await pool.query("INSERT INTO award_certificate(id,user_id,competition_id,competition_title,image_url,status,show_on_homepage,award_year) SELECT id,$1::uuid,bucket,'规模夹具证书',key,'approved',true,2026 FROM unnest($2::uuid[],$3::text[],$4::text[]) AS f(id,bucket,key)",[owner.user_id,ids,bucketIds,keys]);
    const actual=(await pool.query('SELECT count(*)::int AS awards,count(DISTINCT competition_id)::int AS buckets FROM award_certificate')).rows[0];assert.equal(actual.awards,awardCount);assert.equal(actual.buckets,bucketCount);
    fixtureProfile={awards:awardCount,distribution,buckets:bucketCount,targetCompetition:owner.competition_id,targetBucketAwards:awardCount?Math.ceil(awardCount/bucketCount):0,imageBytes:image.length,imageDimensions:[64,32],source:'existing synthetic PNG copied to distinct canonical object keys',clientIdentity:'separate synthetic loopback IP per context; shared-IP limit evidence remains in separate rate mode'};
    if(awardCount){const response=await fetch('http://127.0.0.1:'+port+'/api/awards/'+data.award,{headers:{authorization:'Bearer '+'c'.repeat(64),'x-forwarded-host':new URL(origin).host,'x-forwarded-proto':'http','x-forwarded-for':'127.0.0.1'},signal:AbortSignal.timeout(15000)});assert.equal(response.status,200);data.assetUrl=(await response.json()).award.imageUrl;}
    else{data.award=null;data.assetUrl=null;}
    await writeFile(path.join(output,'fixture-profile.json'),JSON.stringify(fixtureProfile,null,2));
  }
  if(faultMode){await runFaultProbe(data);}else if(rateProbe){
    const samples=[];let tag=null;
    const read=async(index)=>{const started=performance.now(),response=await fetch(origin+data.assetUrl,{headers:{'x-test-client-ip':'127.0.0.2',...(tag?{'if-none-match':tag}:{})},redirect:'manual',signal:AbortSignal.timeout(10000)});tag??=response.headers.get('etag');const bytes=(await response.arrayBuffer()).byteLength;const row={index,status:response.status,headers:{cacheControl:response.headers.get('cache-control'),retryAfter:response.headers.get('retry-after'),serverTiming:response.headers.get('server-timing'),requestId:response.headers.get('x-request-id')},bytes,totalMs:performance.now()-started};samples.push(row);return row;};
    for(let index=1;index<=130;index++)await read(index);
    const firstDenied=samples.find(row=>row.status===429);assert.ok(firstDenied);
    assert.equal(firstDenied.index,121);assert.equal(samples[0].status,200);
    assert.ok(samples.slice(1,120).every(row=>row.status===304));assert.ok(samples.slice(120).every(row=>row.status===429));
    const retrySeconds=Number(firstDenied.headers.retryAfter);assert.ok(Number.isInteger(retrySeconds)&&retrySeconds>0&&retrySeconds<=60);
    await writeFile(path.join(output,'rate-progress.json'),JSON.stringify({revisions,samples},null,2));console.log(JSON.stringify({firstDenied:firstDenied.index,retrySeconds,waitingForActualWindow:true}));
    await delay(retrySeconds*1000+250);
    const recovered=await read(131);assert.equal(recovered.status,304);assert.equal(recovered.headers.cacheControl,'public, max-age=0, must-revalidate');
    await writeFile(path.join(output,'rate-report.json'),JSON.stringify({revisions,scope:'130 sequential requests through actual Web/API, one synthetic shared loopback ingress identity, local Redis-compatible quota fixture; actual Retry-After wait then conditional recovery. No production/campus traffic or quota changes.',firstDenied:firstDenied.index,retrySeconds,samples},null,2));console.log('Shared fixture identity:120 allowed,10 denied,actual-window recovery304');
  }else{
  browser=await chromium.launch({headless:true,executablePath:executable});
  await writeFile(path.join(output,'browser.json'),JSON.stringify({version:browser.version(),launchedAt:new Date().toISOString()},null,2));
  const loginContext=await browser.newContext({viewport:{width:1440,height:900}}),login=await loginContext.newPage();
  await login.goto(origin+'/sign-in');await login.getByLabel('邮箱',{exact:true}).fill('browser-admin@example.invalid');await login.locator('input[name="password"]').fill('synthetic-browser-password-99');
  await login.getByRole('button',{name:'登录',exact:true}).click();await login.waitForURL(url=>!url.pathname.includes('sign-in'));
  const authenticated=await loginContext.storageState();await loginContext.close(); // Never persist auth state.
  const scoutContext=await browser.newContext(),scout=await scoutContext.newPage();
  assert.equal((await scout.goto(origin+'/awards')).status(),200);
  let yearHref=null,competitionHref=null;
  if(awardCount!==0){
  yearHref=await scout.locator('main a[href^="/awards/year/"]').first().getAttribute('href');assert.ok(yearHref);
  assert.equal((await scout.goto(origin+yearHref)).status(),200);
  competitionHref=await scout.locator(matrixMode?'main a[href="'+yearHref+'/'+fixtureProfile.targetCompetition+'"]':'main a[href^="'+yearHref+'/" ]').first().getAttribute('href');assert.ok(competitionHref);
  }else{assert.ok((await scout.locator('main:visible').innerText()).includes('暂无已通过审核的获奖证书'));assert.equal(await scout.locator('main a[href^="/awards/year/"]').count(),0);competitionHref='/awards';}
  assert.equal(new URL(competitionHref,origin).origin,origin);await scoutContext.close();
  console.log(JSON.stringify({scouted:['/awards',yearHref,competitionHref],syntheticAward:data.award}));
  let lastContext,lastPage,nextCaseAt=0;
  for(const viewport of [{width:390,height:844},{width:1440,height:900}])for(const loggedIn of [false,true])for(const throttled of [false,true])for(let repeat=0;repeat<repetitions;repeat++){
    await delay(Math.max(0,nextCaseAt-performance.now()));nextCaseAt=performance.now()+3000;const caseStartedAt=new Date().toISOString();
    const context=await browser.newContext({viewport,deviceScaleFactor:1,...(loggedIn?{storageState:authenticated}:{}),...(matrixMode?{extraHTTPHeaders:{'x-test-client-ip':'127.1.0.'+String(results.length+1)}}:{})});
    await context.addInitScript(()=>{
      window.__publicReadMetrics={lcp:null,cls:0,shifts:[],longTasks:[],events:[],unsupported:[]};const m=window.__publicReadMetrics;
      const watch=(type,callback,extra={})=>{try{new PerformanceObserver(list=>{for(const entry of list.getEntries())callback(entry);}).observe({type,buffered:true,...extra});}catch{m.unsupported.push(type);}};
      watch('largest-contentful-paint',e=>{m.lcp={time:e.startTime,url:e.url,tag:e.element?.tagName??null,size:e.size};});
      watch('layout-shift',e=>{if(!e.hadRecentInput){m.cls+=e.value;m.shifts.push({time:e.startTime,value:e.value,tags:e.sources?.map(source=>source.node?.tagName??null)});}});
      watch('longtask',e=>m.longTasks.push({time:e.startTime,duration:e.duration}));
      watch('event',e=>{if(e.interactionId)m.events.push({name:e.name,time:e.startTime,duration:e.duration,processingStart:e.processingStart,processingEnd:e.processingEnd,interactionId:e.interactionId});},{durationThreshold:16});
    });
    const page=await context.newPage();page.setDefaultTimeout(30000);
    const cdp=await context.newCDPSession(page);await cdp.send('Network.enable');await cdp.send('Emulation.setCPUThrottlingRate',{rate:throttled?4:1});
    if(throttled)await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:150,downloadThroughput:500000,uploadThroughput:93750,connectionType:'cellular4g'});
    const urls=new Map(),loaders=new Map(),navigationLoaders=[],responses=[],conditional=new Set(),errors=[],assetFailures=[];
    activeCase={viewport,loggedIn,throttled,repeat,responses,urls,conditional};
    cdp.on('Network.requestWillBeSent',e=>{urls.set(e.requestId,e.request.url);loaders.set(e.requestId,e.loaderId);if(e.type==='Document')navigationLoaders.push(e.loaderId);});
    cdp.on('Network.loadingFailed',e=>{if(urls.get(e.requestId)?.includes('/api/portal/assets?'))assetFailures.push({navigation:loaders.get(e.requestId)===navigationLoaders[0]?'cold':loaders.get(e.requestId)===navigationLoaders[1]?'warm':'other',canceled:e.canceled===true,error:e.errorText});});
    cdp.on('Network.requestWillBeSentExtraInfo',e=>{if(header(e.headers,'if-none-match'))conditional.add(e.requestId);});
    cdp.on('Network.responseReceivedExtraInfo',e=>responses.push({id:e.requestId,status:e.statusCode,cacheControl:header(e.headers,'cache-control'),timing:header(e.headers,'server-timing'),requestId:header(e.headers,'x-request-id')}));
    page.on('pageerror',error=>errors.push(error.message));
    const tracing=repeat===0&&!loggedIn&&(!matrixMode||awardCount===1000);
    if(tracing)await cdp.send('Tracing.start',{categories:'devtools.timeline,blink.user_timing,v8.execute,disabled-by-default-v8.cpu_profiler',transferMode:'ReturnAsStream'});
    const response=await page.goto(origin+competitionHref);assert.equal(response.status(),200);
    if(awardCount!==0)await page.waitForFunction(()=>{const img=document.querySelector('main img');return img?.complete&&img.naturalWidth>0;});else assert.ok((await page.locator('main:visible').innerText()).includes('暂无已通过审核的获奖证书'));
    const coldMetrics=await capture(page);
    const certificateNodes=await page.locator('main a[href^="/awards/"]:not([href*="/year/"])').evaluateAll(elements=>elements.map(element=>({href:element.getAttribute('href'),laidOut:element.getBoundingClientRect().width>0&&element.getBoundingClientRect().height>0,hiddenAncestor:element.closest('[hidden]')?.id??null})));
    const pageCertificateCount=new Set(certificateNodes.map(node=>node.href)).size;
    const certificateDom={totalLinks:certificateNodes.length,distinctCertificates:pageCertificateCount,laidOutLinks:certificateNodes.filter(node=>node.laidOut).length,hiddenLinks:certificateNodes.filter(node=>node.hiddenAncestor).length};
    if(matrixMode){
      const expected=awardCount===0?0:Math.min(24,fixtureProfile.targetBucketAwards);
      if(pageCertificateCount!==expected||certificateDom.laidOutLinks!==expected){
        const nodes=()=>page.locator('main a[href^="/awards/"]:not([href*="/year/"])').evaluateAll(elements=>elements.map(element=>({href:element.getAttribute('href'),text:element.textContent?.slice(0,80),width:element.getBoundingClientRect().width,height:element.getBoundingClientRect().height,hiddenAncestor:element.closest('[hidden]')?.id??null,mainId:element.closest('main')?.id??null})));
        const initial=await nodes();await page.screenshot({path:path.join(output,'unexpected-cards.png'),fullPage:true});await delay(2000);const later=await nodes();
        await writeFile(path.join(output,'unexpected-cards.json'),JSON.stringify({expected,initial,later},null,2));
      }
      assert.equal(pageCertificateCount,expected);assert.equal(certificateDom.laidOutLinks,expected);
    }
    if(repeat===0)await page.screenshot({path:path.join(output,`${viewport.width}-${loggedIn?'member':'anonymous'}-${throttled?'4g':'normal'}-cold.png`),fullPage:true});
    assert.equal((await page.reload()).status(),200);if(awardCount!==0)await page.waitForFunction(()=>{const img=document.querySelector('main img');return img?.complete&&img.naturalWidth>0;});else assert.ok((await page.locator('main:visible').innerText()).includes('暂无已通过审核的获奖证书'));
    const warmMetrics=await capture(page);
    const fetched=awardCount===0?null:await page.evaluate(async asset=>{const r=await fetch(asset,{cache:'no-cache'});return {status:r.status,decodedBytes:(await r.arrayBuffer()).byteLength};},data.assetUrl);await delay(50);
    assert.ok(navigationLoaders[0]&&navigationLoaders[1]&&navigationLoaders[0]!==navigationLoaders[1]);
    const cold=responses.filter(r=>urls.get(r.id)?.includes('/api/portal/assets?')&&loaders.get(r.id)===navigationLoaders[0]),warm=responses.filter(r=>urls.get(r.id)?.includes('/api/portal/assets?')&&loaders.get(r.id)===navigationLoaders[1]);
    if(awardCount===0){assert.deepEqual(cold,[]);assert.deepEqual(warm,[]);assert.equal(fetched,null);}else{assert.ok(cold.some(r=>r.status===200));assert.ok(warm.some(r=>r.status===304&&conditional.has(r.id)));assert.equal(fetched.status,200);assert.ok(fetched.decodedBytes>0);}
    for(const r of [...cold,...warm]){assert.equal(r.cacheControl,'public, max-age=0, must-revalidate');assert.match(r.timing??'',expectBff?/^api;dur=\d+(?:\.\d+)?(?:, (?:data|query|assets|eligibility|storage);dur=\d+(?:\.\d+)?)*, bff;dur=\d+(?:\.\d+)?$/:/^api;dur=\d+(?:\.\d+)?(?:, (?:data|query|assets|eligibility|storage);dur=\d+(?:\.\d+)?)*$/);}
    const identity=await page.evaluate(async()=>(await fetch('/api/me/session',{cache:'no-store'})).status);assert.equal(identity,loggedIn?200:401);
    const detail=page.locator(matrixMode?'main a[href^="/awards/"]:not([href*="/year/"])':'main a[href="/awards/'+data.award+'"]'),back=page.locator('main a[href="'+yearHref+'"]');let interaction=null;
    if(await detail.count()){const href=await detail.first().getAttribute('href');assert.match(href,/^\/awards\/[a-f0-9-]{36}$/);await detail.first().click();await page.waitForURL(origin+href);await delay(100);interaction={action:'C certificate link to detail',...(await capture(page))};}
    else if(await back.count()){await back.first().click();await page.waitForURL(origin+yearHref);await delay(100);interaction={action:'C breadcrumb back to B',...(await capture(page))};}
    assert.deepEqual(errors,[]);
    let trace=null;
    if(tracing){const complete=new Promise(resolve=>cdp.once('Tracing.tracingComplete',resolve));await cdp.send('Tracing.end');const {stream}=await complete;const chunks=[];while(true){const chunk=await cdp.send('IO.read',{handle:stream});chunks.push(Buffer.from(chunk.data,chunk.base64Encoded?'base64':'utf8'));if(chunk.eof)break;}await cdp.send('IO.close',{handle:stream});trace=`trace-${viewport.width}-${throttled?'4g':'normal'}.json`;await writeFile(path.join(output,trace),Buffer.concat(chunks));}
    const safe=rows=>rows.map(({id,...row})=>({...row,conditional:conditional.has(id)}));
    results.push({startedAt:caseStartedAt,finishedAt:new Date().toISOString(),viewport,dpr:1,loggedIn,throttled,repeat,trace,identity,pageCertificateCount,certificateDom,cold:coldMetrics,warm:warmMetrics,coldProtocol:safe(cold),warmProtocol:safe(warm),browserFetch:fetched,interaction,assetFailures,errors});
    await writeFile(path.join(output,'progress.json'),JSON.stringify(results,null,2));console.log(JSON.stringify({completed:results.length,viewport,loggedIn,throttled,repeat,cold: cold.map(r=>r.status),warm:warm.map(r=>r.status)}));
    if(lastContext)await lastContext.close();lastContext=context;lastPage=page;
  }
  let withdrawn=null;if(awardCount!==0){const fixtureDb=new URL(databaseUrl);fixtureDb.pathname='/'+data.databaseName;pool??=new Pool({connectionString:fixtureDb.toString()});assert.equal((await pool.query("UPDATE award_certificate SET status='rejected',updated_at=now() WHERE id=$1",[data.award])).rowCount,1);
  withdrawn=await lastPage.evaluate(async asset=>(await fetch(asset,{cache:'no-cache'})).status,data.assetUrl);assert.equal(withdrawn,404);}
  await writeFile(path.join(output,'report.json'),JSON.stringify({revisions,buildIds,fixtureProfile,repetitions,chrome:browser.version(),scoutedPaths:['/awards',yearHref,competitionHref],network:{normal:'loopback, unthrottled',limited:'150ms latency,4Mbps download,0.75Mbps upload,CPU4x'},scope:'Selected finite synthetic fixture; shared warm API per run, browser context/reload cold/warm and min3second case starts. Actual repetitions and page certificate counts are recorded. Scale mode isolates loopback client IP per context; shared-IP quota evidence is separate. Traces are flagged, largest-scale only in matrix mode. No stable tails/field CWV, real-device, real OSS, cgroup or production inference. Event candidates remain null when unobserved.',results,withdrawn},null,2));
  await lastContext.close();console.log('Public browser fixture completed:'+results.length+' contexts');
  }
}catch(error){
  const current=activeCase&&{viewport:activeCase.viewport,loggedIn:activeCase.loggedIn,throttled:activeCase.throttled,repeat:activeCase.repeat,assetResponses:activeCase.responses.filter(row=>activeCase.urls.get(row.id)?.includes('/api/portal/assets?')).map(({id,...row})=>({...row,conditional:activeCase.conditional.has(id)}))};
  await writeFile(path.join(output,'failure.json'),JSON.stringify({completed:faultMode?faultRowsCompleted:results.length,error:{name:error.name,message:error.message},current},null,2));
  throw error;
}finally{
  await pool?.end();await browser?.close();await writeFile(done,'complete');
  const status=await Promise.race([exited,delay(30000,undefined,{ref:false}).then(()=>({timeout:true}))]);await writeFile(path.join(output,'http.log'),log);
  if(status.timeout){child.kill();throw Error('HTTP fixture failed to clean up');}assert.equal(status.code,0,'Actual paired fixture must also pass');
}
