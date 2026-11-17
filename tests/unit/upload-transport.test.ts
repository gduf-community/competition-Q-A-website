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
 '@/server/repositories/application-repository':'export async function canUserDownloadRegistrationAttachment(){return false}',
 '@/server/services/public-asset-service':'export async function getAssetReferences(){return []};export async function getPublicAssetVersion(){return null}',
 '@/lib/storage/storage-driver':'export async function readUploadedFile(){throw Error("Unexpected read")};export async function saveUploadedFile(input){if(process.env.FIXTURE_S3_FAIL)throw Error("SyntheticStorageFailure");const b=await input.file.arrayBuffer();if(process.env.FIXTURE_STORAGE_WAIT){await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,1000);const abort=()=>{clearTimeout(timer);reject(new Error("SyntheticAbort"))};input.signal.addEventListener("abort",abort,{once:true});if(input.signal.aborted)abort();});input.signal.throwIfAborted();}return {sizeBytes:b.byteLength,storageKey:"synthetic",publicUrl:"synthetic",originalName:"synthetic",storedName:"synthetic",mimeType:"application/pdf"}}',

 'next-auth/jwt':'export async function getToken(){return null}',
 '@/lib/auth/session':'export async function resolveCurrentSessionUser(){return undefined};export async function getSessionUser(){const role=process.env.FIXTURE_ROLE;return {id:role?"synthetic-user":undefined,role:role||"student_user",roles:role?[role]:[],scopedCompetitionIds:[],scopedClubSlugs:[],source:role?"authjs":"anonymous",sessionVersion:0,sessionExpiresAt:Date.now()+60000}}',
 '@/lib/security/situation-geo':'export function resolveSituationGeo(){return {country:"fiction",province:"fiction"}}; export function isGuangdongRegion(){return false}',
 '@/lib/security/situation-policy':'export function evaluateSituationAccessDecision({policy}){return {allowed:policy.allow,reason:"fixture",riskLevel:"low"}}',
 '@/lib/security/security-event':'export async function safeEmitSecurityEvent(){};export function resolveClientIp(){return "203.0.113.8"}',
 '@/server/repositories/security-situation-repository':'export async function getAccessPolicy(){return {config:{allow:process.env.FIXTURE_ALLOW!=="false"}}};export async function checkIpWhitelisted(){return false};export async function createAccessLog(){}',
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
 return compile(path.join(root,entry)) as {POST:(request:Request)=>Promise<Response>;withUploadTransport:(request:Request,handler:()=>Promise<Response>)=>Promise<Response>};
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
test('transport preserves the reviewed baseline except explicit session-version and cookie binding',()=>{
 const current=readFileSync('src/lib/security/transport-guard.ts','utf8').replaceAll('\r\n','\n');
 const versionCheck='resolveCurrentSessionUser(userId, token?.sessionVersion ?? 0)';
 assert.ok(current.includes(versionCheck));
 // #162 deliberately adds current session-version validation; retain the prior
 // transport snapshot after excluding precisely that call-site change.
 assert.ok(current.includes('cookieName, salt: cookieName'));
 const source=current.replace(versionCheck,'resolveCurrentSessionUser(userId)')
  .replace('  const cookieName = process.env.NODE_ENV === "production" ? "__Secure-authjs.session-token" : "authjs.session-token";\n','')
  .replace(', cookieName, salt: cookieName','');
 // Digest is from the main baseline, normalized to LF on every platform.
 // Re-locked after reviewed fix ac5948d（保留鉴权边界并降低上传内存占用）。
 assert.equal(createHash('sha256').update(source).digest('hex'),'ac0daa1e1cfd9dddd0e577f3175dfa65bede25b7851683e184238da6fe1642f9');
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
