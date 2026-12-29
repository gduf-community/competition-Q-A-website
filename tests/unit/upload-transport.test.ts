import { test, after } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import ts from 'typescript';
import path from 'node:path';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';
// Windows 下 os.tmpdir() 读取 TEMP 而非 TMPDIR。两个测试文件并行跑在独立子进程，
// 只设 TMPDIR 会共享真实系统临时目录，互相看到对方在途的 competition-upload-* 目录。
// 三个环境变量都指向隔离目录，结束后恢复。
const previousTmp:Record<string,string|undefined>={};
const isolatedTmp=mkdtempSync(tmpdir()+'/upload-fixture-');
for(const k of ['TMPDIR','TEMP','TMP']){previousTmp[k]=process.env[k];process.env[k]=isolatedTmp;}
after(()=>{for(const k of ['TMPDIR','TEMP','TMP']){if(previousTmp[k]===undefined)delete process.env[k];else process.env[k]=previousTmp[k];}rmSync(isolatedTmp,{recursive:true,force:true});});
const root=process.cwd();
const require=createRequire(path.join(root,'package.json'));
const mocks:Record<string,string>={
 '@/lib/server/observability':'export async function reportEvent(){};export async function reportApiError(){}',
 '@/lib/security/rate-limit':'export async function enforceRateLimit(){};export function resolveRateLimitClientKey(){return "fixture"};export class RateLimitExceededError extends Error{};export class RateLimitConfigurationError extends Error{}',
 '@/server/repositories/application-repository':'export async function canUserDownloadRegistrationAttachment(){return process.env.FIXTURE_REGISTRATION_ALLOWED==="true"};export async function listApplicationsVisibleToUser(){return []};export async function listApplicationsForExport(){return [{id:"synthetic-application",competitionTitle:"synthetic-export-private",applicantName:"synthetic-applicant",studentNo:"202600001",college:"college",major:"major",grade:"2026",phone:"13800000000",email:"student@example.invalid"}]};export async function listRegistrationTeamMembersForExport(){return []}',
 '@/lib/db/client':'export function getDb(){return {insert(){return {async values(value){process.env.FIXTURE_AUDIT_CALLS=String(Number(process.env.FIXTURE_AUDIT_CALLS||0)+1);await new Promise(resolve=>setTimeout(resolve,5));if(process.env.FIXTURE_AUDIT_FAIL)throw new Error("SyntheticAuditFailure");process.env.FIXTURE_AUDIT_RECORD=JSON.stringify(value);process.env.FIXTURE_AUDIT_COMPLETED="true";}}}}}',
 '@/lib/db/schema':'export const eventLogs={};',
 '@/server/services/public-asset-service':'export async function getAssetReferences(){return process.env.FIXTURE_REF_OWNER?[{owner:process.env.FIXTURE_REF_OWNER}]:[]};export async function getPublicAssetVersion(){return null}',
 '@/lib/storage/storage-driver':'export async function readUploadedFile(){if(!process.env.FIXTURE_DOWNLOAD)throw Error("Unexpected read");process.env.FIXTURE_READ_COUNT=String(Number(process.env.FIXTURE_READ_COUNT||0)+1);return Buffer.from("%PDF-1.7 synthetic private bytes")};export async function saveUploadedFile(input){if(process.env.FIXTURE_S3_FAIL)throw Error("SyntheticStorageFailure");const b=await input.file.arrayBuffer();if(process.env.FIXTURE_STORAGE_WAIT){await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,1000);const abort=()=>{clearTimeout(timer);reject(new Error("SyntheticAbort"))};input.signal.addEventListener("abort",abort,{once:true});if(input.signal.aborted)abort();});input.signal.throwIfAborted();}return {sizeBytes:b.byteLength,storageKey:"synthetic",publicUrl:"synthetic",originalName:"synthetic",storedName:"synthetic",mimeType:"application/pdf"}}',

 'next-auth/jwt':'export async function getToken(){return process.env.FIXTURE_TRANSPORT_USER?{uid:"synthetic-user",sessionVersion:0}:null}',
 '@/lib/auth/operator-session':'export async function resolveCurrentSessionUser(){process.env.FIXTURE_IDENTITY_READS=String(Number(process.env.FIXTURE_IDENTITY_READS||0)+1);const role=process.env.FIXTURE_TRANSPORT_USER;return role?{id:"synthetic-user",role,roles:[role],scopedCompetitionIds:[],scopedClubSlugs:[],source:"authjs"}:undefined}',
 '@/lib/auth/session':'export async function getSessionUser(options={}){process.env.FIXTURE_CURRENT_AUTH=String(options.requireCurrentAuthorization??false);const role=process.env.FIXTURE_ROLE;return {id:role?"synthetic-user":undefined,name:"synthetic-user",email:"student@example.invalid",role:role||"student_user",roles:role?[role]:[],source:"authjs",sessionVersion:9,sessionExpiresAt:Date.now()+60000,registrationGrants:process.env.FIXTURE_REGISTRATION_GRANT==="true"?[{id:"synthetic-grant",role:"business_admin",scopeType:"global",competitionId:null,clubSlug:null,expiresAt:null,revokedAt:null}]:[],scopedCompetitionIds:(process.env.FIXTURE_COMPETITIONS||"").split(",").filter(Boolean),scopedClubSlugs:(process.env.FIXTURE_CLUBS||"").split(",").filter(Boolean)}}',
 '@/lib/security/situation-geo':'export function resolveSituationGeo(){return {country:"fiction",province:"fiction"}}; export function isGuangdongRegion(){return false}',
 '@/lib/security/situation-policy':'export function evaluateSituationAccessDecision({policy,isAdmin}){return {allowed:policy.allow||(isAdmin&&policy.adminBypass),reason:"fixture",riskLevel:"low"}}',
 '@/lib/security/security-event':'export async function safeEmitSecurityEvent(){};export function resolveClientIp(){return "203.0.113.8"}',
 '@/server/repositories/security-situation-repository':'export async function getAccessPolicy(){return {config:{allow:process.env.FIXTURE_ALLOW!=="false",adminBypass:true}}};export async function checkIpWhitelisted(){return false};export async function createAccessLog(){}',
};
async function load(entry="src/lib/security/upload-transport.ts"){
 const cache=new Map<string,unknown>();
 function compile(name:string): unknown {
  if(cache.has(name))return cache.get(name);
  const source=mocks[name]??readFileSync(name,'utf8');
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  const mod={exports:{}};cache.set(name,mod.exports);
  const resolve=(spec:string):unknown=>{
   if(mocks[spec])return compile(spec);
   if(spec.startsWith('@/'))return compile(path.join(root,'src',spec.slice(2))+'.ts');
   if(spec.startsWith('.'))return compile(path.resolve(path.dirname(name),spec)+'.ts');
   return require(spec);
  };
  new Function('require','module','exports',compiled)(resolve,mod,mod.exports);return mod.exports;
 }
 return compile(path.join(root,entry)) as {POST:(request:Request)=>Promise<Response>;GET:(request:Request)=>Promise<Response>;HEAD:(request:Request)=>Promise<Response>;withUploadTransport:(request:Request,handler:()=>Promise<Response>)=>Promise<Response>};
}
test('upload transport: real token/IP validation precedes body; allow/deny preserve headers and cookie',async()=>{
 const saved={...process.env};process.env.API_SERVICE_TOKEN='a'.repeat(64);process.env.WEB_TRUSTED_ORIGIN='https://fixture.invalid';Object.assign(process.env,{NODE_ENV:'production'});
 try{
 const {withUploadTransport}=await load();
 const valid={authorization:'Bearer '+'a'.repeat(64),'x-forwarded-host':'fixture.invalid','x-forwarded-proto':'https','x-forwarded-for':'203.0.113.8'};
 for(const [headers,status,allow] of [[{},403,true],[{...valid,'x-forwarded-host':'attacker.invalid'},403,true],[{...valid,'x-forwarded-for':'not-an-ip'},403,true],[valid,403,false],[valid,201,true]] as [Record<string,string>,number,boolean][]){
 process.env.FIXTURE_ALLOW=String(allow);let called=false;
 const req=new NextRequest('https://fixture.invalid/api/uploads',{method:'POST',headers,body:'synthetic-body'});
 const response=await withUploadTransport(req,async()=>{called=true;return new Response('{}',{status:201})});
 assert.equal(response.status,status);assert.equal(called,status===201);assert.equal(req.bodyUsed,false);assert.ok(response.headers.get('content-security-policy'));
 if(status===201)assert.match(response.headers.get('set-cookie')||'',/competition_csrf_token=/);
 }
 }finally{for(const k of Object.keys(process.env))if(!(k in saved))delete process.env[k];Object.assign(process.env,saved);}
});
test('transport retains the reviewed surrounding baseline and explicit session-version/cookie binding',()=>{
 const current=readFileSync('src/lib/security/transport-guard.ts','utf8').replaceAll('\r\n','\n');
 const versionCheck='resolveCurrentSessionUser(userId, token?.sessionVersion ?? 0)';
 assert.ok(current.includes(versionCheck));
 const resolverImport='import { resolveCurrentSessionUser } from "@/lib/auth/operator-session";';
 assert.ok(current.includes(resolverImport));
 // #162 deliberately adds current session-version validation; retain the prior
 // transport snapshot after excluding precisely that call-site change.
 assert.ok(current.includes('cookieName, salt: cookieName'));
 const start=current.indexOf('  const whitelistMatched =');
 const end=current.indexOf('  const isGuangdong =',start);
 assert.ok(start>0&&end>start);
 // M03's identity decision is exercised below. Preserve the older digest for
 // every surrounding transport statement instead of replacing its baseline.
 const originalDecision=`  const currentUser = userId ? await resolveCurrentSessionUser(userId, token?.sessionVersion ?? 0).catch(() => undefined) : undefined;
  const role = currentUser?.role ?? null;
  const isAdmin = currentUser ? canAccessDashboard(currentUser) : false;
  const whitelistMatched = ip ? await checkIpWhitelisted(ip) : false;
  const decision = evaluateSituationAccessDecision({
    country: geo.country,
    province: geo.province,
    isWhitelisted: whitelistMatched,
    isAdmin,
    isLocalIp: isLocalIp(ip),
    policy: policy.config,
  });
`;
 const source=(current.slice(0,start)+originalDecision+current.slice(end)).replace(versionCheck,'resolveCurrentSessionUser(userId)')
  .replace(resolverImport,'import { resolveCurrentSessionUser } from "@/lib/auth/session";')
  .replace('  const cookieName = process.env.NODE_ENV === "production" ? "__Secure-authjs.session-token" : "authjs.session-token";\n','')
  .replace(', cookieName, salt: cookieName','');
 // Digest is from the main baseline, normalized to LF on every platform.
 // Re-locked after reviewed fix ac5948d（保留鉴权边界并降低上传内存占用）。
 assert.equal(createHash('sha256').update(source).digest('hex'),'ac0daa1e1cfd9dddd0e577f3175dfa65bede25b7851683e184238da6fe1642f9');
});

test('transport skips ordinary identity reads but preserves bypass and role-bearing log reads',async()=>{
 const saved={...process.env};
 Object.assign(process.env,{API_SERVICE_TOKEN:'a'.repeat(64),WEB_TRUSTED_ORIGIN:'https://fixture.invalid',NODE_ENV:'production'});
 try{
  const {withUploadTransport}=await load();
  const headers={authorization:'Bearer '+'a'.repeat(64),'x-forwarded-host':'fixture.invalid','x-forwarded-proto':'https','x-forwarded-for':'203.0.113.8',accept:'text/html'};
  for(const [allow,role,path,method,expected,reads] of [
   [true,'student_user','/api/uploads','POST',201,0],
   [false,'student_user','/api/uploads','POST',403,1],
   [false,'super_admin','/api/uploads','POST',201,1],
   [true,'super_admin','/api/web/access','GET',201,1],
  ] as [boolean,string,string,string,number,number][]){
   process.env.FIXTURE_ALLOW=String(allow);process.env.FIXTURE_TRANSPORT_USER=role;process.env.FIXTURE_IDENTITY_READS='0';
   const response=await withUploadTransport(new NextRequest('https://fixture.invalid'+path,{method,headers}),async()=>new Response('{}',{status:201}));
   assert.equal(response.status,expected);assert.equal(Number(process.env.FIXTURE_IDENTITY_READS),reads);
  }
 }finally{for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);}
});

test('actual upload route: token/transport/origin/CSRF/auth/permission failures, synthetic storage failure and cleanup',async()=>{
 const saved={...process.env},before=readdirSync(tmpdir()).filter(n=>n.startsWith('competition-upload-')).sort();
 Object.assign(process.env,{API_SERVICE_TOKEN:'a'.repeat(64),WEB_TRUSTED_ORIGIN:'https://fixture.invalid',NODE_ENV:'production',FIXTURE_ALLOW:'true'});
 try{
 const {POST}=await load('src/app/api/uploads/route.ts');
 const valid={authorization:'Bearer '+'a'.repeat(64),'x-forwarded-host':'fixture.invalid','x-forwarded-proto':'https','x-forwarded-for':'203.0.113.8',origin:'https://fixture.invalid',cookie:'competition_csrf_token=fixture','x-csrf-token':'fixture'};
 for(const [headers,role,fail,status] of [
  [{...valid,authorization:''},'super_admin',false,403],
  [{...valid,'x-forwarded-proto':'http'},'super_admin',false,403],
  [{...valid,origin:'https://attacker.invalid'},'super_admin',false,403],
  [{...valid,'x-csrf-token':'wrong'},'super_admin',false,403],
  [valid,'',false,401],[valid,'student_user',false,403],
  [valid,'super_admin',false,201],[valid,'super_admin',true,500],
 ] as [Record<string,string>,string,boolean,number][]){
  if(role)process.env.FIXTURE_ROLE=role;else delete process.env.FIXTURE_ROLE;
  if(fail)process.env.FIXTURE_S3_FAIL='1';else delete process.env.FIXTURE_S3_FAIL;
  const form=new FormData();form.set('scope','competition');form.set('competitionId','synthetic');form.set('files',new File(['%PDF-1.7 synthetic'],'fixture.pdf',{type:'application/pdf'}));
  const request=new Request('https://fixture.invalid/api/uploads',{method:'POST',headers,body:form});
  const response=await POST(request);assert.equal(response.status,status);assert.ok(response.headers.get('content-security-policy'));
  assert.deepEqual(readdirSync(tmpdir()).filter(n=>n.startsWith('competition-upload-')).sort(),before);
 }
 delete process.env.FIXTURE_S3_FAIL;process.env.FIXTURE_ROLE='super_admin';process.env.FIXTURE_STORAGE_WAIT='1';
 const controller=new AbortController(),form=new FormData();form.set('scope','competition');form.set('competitionId','synthetic');form.set('files',new File(['%PDF-1.7 synthetic'],'fixture.pdf',{type:'application/pdf'}));
 const pending=POST(new Request('https://fixture.invalid/api/uploads',{method:'POST',headers:valid,body:form,signal:controller.signal}));
 setTimeout(()=>controller.abort(),30);const aborted=await pending;assert.equal(aborted.status,408);
 assert.deepEqual(readdirSync(tmpdir()).filter(n=>n.startsWith('competition-upload-')).sort(),before);
 delete process.env.FIXTURE_STORAGE_WAIT;
 const retryForm=new FormData();retryForm.set('scope','competition');retryForm.set('competitionId','synthetic');retryForm.set('files',new File(['%PDF-1.7 synthetic'],'fixture.pdf',{type:'application/pdf'}));
 assert.equal((await POST(new Request('https://fixture.invalid/api/uploads',{method:'POST',headers:valid,body:retryForm}))).status,201);
 }finally{for(const k of Object.keys(process.env))if(!(k in saved))delete process.env[k];Object.assign(process.env,saved);}
});

test('registration export awaits one persisted outcome and releases no export bytes after audit failure or denial',async()=>{
 const saved={...process.env};
 try{
 const {GET}=await load('src/app/api/admin/applications/export/route.ts');
 for(const [role,grant,auditFailure,status]of [
  ['business_admin',true,false,200],['business_admin',true,true,503],
  ['',false,false,401],['business_admin',false,false,403],
 ]as [string,boolean,boolean,number][]){
  Object.assign(process.env,{FIXTURE_ROLE:role,FIXTURE_REGISTRATION_GRANT:String(grant),FIXTURE_AUDIT_CALLS:'0',FIXTURE_AUDIT_COMPLETED:'false',FIXTURE_AUDIT_RECORD:''});
  if(auditFailure)process.env.FIXTURE_AUDIT_FAIL='true';else delete process.env.FIXTURE_AUDIT_FAIL;
  const response=await GET(new Request('https://fixture.invalid/api/admin/applications/export?competitionId=123e4567-e89b-42d3-a456-426614174000'));
  assert.equal(response.status,status);
  assert.equal(Number(process.env.FIXTURE_AUDIT_CALLS),1);
  assert.equal(process.env.FIXTURE_AUDIT_COMPLETED,String(!auditFailure));
  assert.match(response.headers.get('cache-control')??'',/no-store/);
  const body=await response.text();
  assert.equal(body.includes('synthetic-export-private'),status===200);
  if(!auditFailure){
   const record=JSON.parse(process.env.FIXTURE_AUDIT_RECORD!);
   assert.equal(record.metadataJson.outcome,status===200?'allowed':'denied');
   assert.equal(record.metadataJson.rowCount,status===200?1:0);
   assert.ok(!process.env.FIXTURE_AUDIT_RECORD!.includes('synthetic-export-private'));
  }
 }
 }finally{for(const k of Object.keys(process.env))if(!(k in saved))delete process.env[k];Object.assign(process.env,saved);}
});

test('personal application list keeps the existing public session fields and excludes current authorization internals',async()=>{
 const saved={...process.env};
 try{
 Object.assign(process.env,{FIXTURE_ROLE:'business_admin',FIXTURE_REGISTRATION_GRANT:'true'});
 const {GET}=await load('src/app/api/me/applications/route.ts');
 const response=await GET(new Request('https://fixture.invalid/api/me/applications'));
 assert.equal(response.status,200);
 assert.equal(process.env.FIXTURE_CURRENT_AUTH,'true');
 const payload=await response.json();
 assert.deepEqual(Object.keys(payload.sessionUser).sort(),['id','name','email','role','roles','scopedCompetitionIds','scopedClubSlugs','source'].sort());
 for(const field of ['registrationGrants','sessionVersion','sessionExpiresAt'])assert.equal(field in payload.sessionUser,false);
 assert.ok(!JSON.stringify(payload).includes('synthetic-grant'));
 assert.match(response.headers.get('cache-control')??'',/no-store/);
 }finally{for(const k of Object.keys(process.env))if(!(k in saved))delete process.env[k];Object.assign(process.env,saved);}
});
