import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { test } from 'node:test';
function load(path, names, mocks = {}) {
  const source = readFileSync(new URL('../../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n').replace(/^import[\s\S]*?;\n/gm, '').replace(/\bexport /g, '');
  return vm.runInNewContext(stripTypeScriptTypes(source) + `\n({${names}})`, {
    URL, Response, Request, Headers, ReadableStream, TextEncoder, AbortSignal, AbortController,
    setTimeout, clearTimeout, EmailQuotaExceededError: class extends Error {}, EmailConfirmationUnconfirmedError: class extends Error {}, ...mocks,
  });
}
const providerPath = 'src/lib/server/email/zeabur-email.ts';
const payload = {to:['test@example.invalid'],subject:'test',html:'test',text:'test'};
function provider(responses) {
  const calls = [];
  return { calls, ...load(providerPath, 'sendZeaburEmail, EmailConfirmationUnconfirmedError', {
    process:{env:{ZEABUR_EMAIL_API_KEY:'synthetic',ZEABUR_EMAIL_FROM:'test@example.invalid'}},
    setTimeout: fn => { queueMicrotask(fn); return 0; }, clearTimeout:()=>{},
    fetch:async(url, options)=>{ calls.push({url, options}); const [status, body] = responses.shift(); return Response.json(body,{status}); },
  }) };
}
for (const status of ['sent','delivered']) test(`pending receipt requires same-ID ${status} confirmation`, async()=>{
  const p=provider([[200,{id:'mail-1',status:'pending'}],[200,{id:'mail-1',status}]]);
  await p.sendZeaburEmail(payload,{signal:new AbortController().signal});
  assert.equal(p.calls.length,2);assert.ok(p.calls[1].url.endsWith('/emails/mail-1'));
  assert.equal(p.calls[1].options.headers.Authorization,'Bearer synthetic');
  assert.equal(p.calls[1].options.redirect,'error');
});
for(const [label,responses] of [
  ['401',[[401,{}]]],['missing ID',[[200,{status:'sent'}]]],
  ['pending then 403',[[200,{id:'mail-1',status:'pending'}],[403,{}]]],
  ['bounce',[[200,{id:'mail-1',status:'pending'}],[200,{id:'mail-1',status:'bounced'}]]],
  ['wrong ID',[[200,{id:'mail-1',status:'pending'}],[200,{id:'other',status:'sent'}]]],
  ['2xx error body',[[200,{success:false}]]],
]) test(`rejects ${label}`,async()=>{await assert.rejects(provider(responses).sendZeaburEmail(payload,{signal:new AbortController().signal}));});
test('deadline abort during polling prevents any further query', async()=>{
 const controller=new AbortController();let calls=0;
 const p=load(providerPath,'sendZeaburEmail',{process:{env:{ZEABUR_EMAIL_API_KEY:'synthetic',ZEABUR_EMAIL_FROM:'synthetic'}},
 fetch:async()=>{calls++;return Response.json({id:'mail-1',status:'pending'})},
 setTimeout:()=>{queueMicrotask(()=>controller.abort());return 0},clearTimeout:()=>{}});
 await assert.rejects(p.sendZeaburEmail(payload,{signal:controller.signal}));assert.equal(calls,1);
});
test('stream sends started then confirmed; legacy JSON preserved',async()=>{
 const {emailCodeResponse}=load('src/lib/auth/email-code-response.ts','emailCodeResponse');
 const work=async(signal,started)=>{started();return Response.json({state:'sent',message:'验证码发出'})};
 const response=await emailCodeResponse(new Request('https://test.invalid',{headers:{accept:'application/x-ndjson'}}),work);
 const rows=(await response.text()).trim().split('\n').map(JSON.parse);assert.deepEqual(rows.map(x=>x.state),['sending','sent']);
 const legacy=await emailCodeResponse(new Request('https://test.invalid'),work);assert.equal((await legacy.json()).state,'sent');
});
test('one 30000ms deadline ends stream and ignores late success',async()=>{
 let expire,finish;let signal;
 const {emailCodeResponse}=load('src/lib/auth/email-code-response.ts','emailCodeResponse',{setTimeout:(fn,ms)=>{assert.equal(ms,30000);expire=fn;return 1},clearTimeout:()=>{}});
 const response=await emailCodeResponse(new Request('https://test.invalid',{headers:{accept:'application/x-ndjson'}}),async(s,start)=>{signal=s;start();return new Promise(resolve=>{finish=resolve})});
 expire();const rows=(await response.text()).trim().split('\n').map(JSON.parse);
 assert.equal(signal.aborted,true);assert.deepEqual(rows.map(x=>x.state),['sending','unconfirmed']);assert.equal(rows[1].status,504);
 finish(Response.json({state:'sent'}));await Promise.resolve();
});
test('failed old attempt cleanup targets only its own hash',async()=>{
 const predicates=[];
 const db={delete:()=>({where:async x=>predicates.push(x)}),insert:()=>({values:async()=>{}})};
 const {persistAndSendEmailCode}=load('src/lib/auth/email-code-delivery.ts','persistAndSendEmailCode',{
 getDb:()=>db,authVerificationTokens:{identifier:'identifier',token:'token'},eq:(a,b)=>[a,b],and:(...parts)=>parts,
 sendEmail:async()=>{throw Error('mock failure')},
 });
 await assert.rejects(persistAndSendEmailCode({identifier:'same-email',tokenHash:'old-hash',confirmation:{signal:new AbortController().signal,onStarted:()=>{}}}));
 assert.equal(JSON.stringify(predicates[1]),JSON.stringify([['identifier','same-email'],['token','old-hash']]));
});
for (const confirmed of [false,true,"forbidden"]) test(`registration route emits ${confirmed?'confirmed success':'failure'} through actual delivery chain`,async()=>{
 const p=provider(confirmed==='forbidden'?[[200,{id:'mail-1',status:'pending'}],[403,{}]]:confirmed?[[200,{id:'mail-1',status:'pending'}],[200,{id:'mail-1',status:'sent'}]]:[[401,{}]]);
 const db={delete:()=>({where:async()=>{}}),insert:()=>({values:async()=>{}}),query:{users:{findFirst:async()=>null}}};
 const delivery=load('src/lib/auth/email-code-delivery.ts','persistAndSendEmailCode',{getDb:()=>db,authVerificationTokens:{},eq:()=>{},and:()=>{},...p, sendEmail:p.sendZeaburEmail});
 const chain={trim(){return this},toLowerCase(){return this},email(){return this}};
 const helper=load('src/lib/auth/email-code-response.ts','emailCodeResponse');
 const {applyHeaderPolicy}=load('src/lib/security/header-policy.ts','applyHeaderPolicy');
 const {POST}=load('src/app/api/auth/register/send-code/route.ts','POST',{
 NextResponse:Response,eq:()=>{},or:()=>{},z:{string:()=>chain,object:()=>({parse:x=>x}),ZodError:class extends Error{}},
 buildSignupEmailCodeIdentifier:()=> 'synthetic',createSignupEmailCode:()=>({rawCode:'000000',tokenHash:'synthetic-hash',expiresAt:new Date(),expireMinutes:10}),resolveSignupEmailCodeDailyLimit:()=>5,
 resolveDayKeyInTimezone:()=> '2026-10-18',getDb:()=>db,isDatabaseConfigured:()=>true,users:{},reportEvent:async()=>{},
 secureResponse:(response,policy)=>applyHeaderPolicy(response,true,policy),
 withApiGuard:async(r,o,cb)=>applyHeaderPolicy(await cb({request:r}),true,"privateNoStore"),hashEmailLookup:()=>'',enforceRateLimit:async()=>{},RateLimitExceededError:class extends Error{},hashSecurityIdentifier:()=>'',resolveClientIp:()=>'',console:{error:()=>{}},...delivery,...helper,EmailConfirmationUnconfirmedError:p.EmailConfirmationUnconfirmedError,
 });
 const response=await POST(new Request('https://test.invalid',{method:'POST',headers:{accept:'application/x-ndjson'},body:JSON.stringify({email:'test@example.invalid'})}));
 const rows=(await response.text()).trim().split('\n').map(JSON.parse);
 assert.deepEqual(rows.map(x=>x.state),['sending',confirmed===true?'sent':'unconfirmed']);assert.equal(rows[1].status,confirmed===true?200:confirmed==="forbidden"?502:500);
 if(confirmed==="forbidden"){assert.equal(rows[1].reason,"provider_confirmation_unavailable");assert.match(rows[1].message,/保留原有效期/);}
 assert.match(response.headers.get('cache-control'),/no-transform/);assert.equal(response.headers.get('x-content-type-options'),'nosniff');assert.equal(response.headers.get('x-accel-buffering'),'no');
});
test('reader cancellation immediately aborts server work before its promise settles',async()=>{
 const {emailCodeResponse}=load('src/lib/auth/email-code-response.ts','emailCodeResponse');let signal;
 const response=await emailCodeResponse(new Request('https://test.invalid',{headers:{accept:'application/x-ndjson'}}),async(s,start)=>{signal=s;start();return new Promise(()=>{})});
 const reader=response.body.getReader();await reader.read();await reader.cancel();assert.equal(signal.aborted,true);
});
test('insert finishing after abort never sends and cleans only this token',async()=>{
 const controller=new AbortController();let finishInsert;let sends=0;const predicates=[];
 const {persistAndSendEmailCode}=load('src/lib/auth/email-code-delivery.ts','persistAndSendEmailCode',{
 getDb:()=>({delete:()=>({where:async x=>predicates.push(x)}),insert:()=>({values:()=>new Promise(r=>finishInsert=r)})}),
 authVerificationTokens:{identifier:'identifier',token:'token'},eq:(a,b)=>[a,b],and:(...parts)=>parts,sendEmail:async()=>{sends++},
 });
 const work=persistAndSendEmailCode({identifier:'email',tokenHash:'hash',confirmation:{signal:controller.signal,onStarted:()=>assert.fail('must not start')}});
 await new Promise(r=>setImmediate(r));controller.abort();finishInsert();await assert.rejects(work);
 assert.equal(sends,0);assert.equal(JSON.stringify(predicates[1]),JSON.stringify([['identifier','email'],['token','hash']]));
});
for(const succeeds of [true,false]) test(`reset-style delivery without confirmation retains ${succeeds?'acceptance':'failure'} semantics`,async()=>{
 const p=provider(succeeds?[[200,{id:'mail-1',status:'pending'}]]:[[401,{}]]);let deletes=0;
 const {persistAndSendEmailCode}=load('src/lib/auth/email-code-delivery.ts','persistAndSendEmailCode',{
 getDb:()=>({delete:()=>({where:async()=>deletes++}),insert:()=>({values:async()=>{}})}),authVerificationTokens:{},eq:()=>{},and:()=>{},...p, sendEmail:p.sendZeaburEmail});
 const work=persistAndSendEmailCode({identifier:'reset:synthetic',tokenHash:'hash'});
 if(succeeds)await work;else await assert.rejects(work);
 assert.equal(p.calls.length,1);assert.equal(deletes,succeeds?1:2);
});
test('confirmation at 25 seconds succeeds within the new 30 second budget',async()=>{
 let time=0;const timers=[];
 const later=(fn,ms)=>{const item={fn,at:time+ms};timers.push(item);return item};
 const advance=ms=>{time+=ms;for(const item of timers)if(!item.done&&item.at<=time){item.done=true;item.fn()}};
 const {emailCodeResponse}=load('src/lib/auth/email-code-response.ts','emailCodeResponse',{setTimeout:later,clearTimeout:item=>{item.done=true}});
 let complete=false;
 const pending=emailCodeResponse(new Request('https://test.invalid'),async()=>new Promise(resolve=>later(()=>resolve(Response.json({state:'sent'})),25000))).then(response=>{complete=true;return response});
 advance(10000);await new Promise(r=>setImmediate(r));assert.equal(complete,false);
 advance(15000);assert.equal((await (await pending).json()).state,'sent');
});
test('known failure returns immediately without waiting for the 30 second deadline',async()=>{
 let cleared=false;
 const {emailCodeResponse}=load('src/lib/auth/email-code-response.ts','emailCodeResponse',{setTimeout:()=>1,clearTimeout:()=>{cleared=true}});
 const response=await emailCodeResponse(new Request('https://test.invalid'),async()=>Response.json({message:'rejected'},{status:500}));
 assert.equal(response.status,500);assert.equal(cleared,true);
});


for (const outcome of ['403','404','429','500','network','json','unknown','missing status','mismatch','poll abort','query abort','receipt abort','late success abort','bounced','complained','post reject','invalid receipt','post network']) {
 test(`delivery lifecycle: ${outcome}`,async()=>{
  const controller=new AbortController();let calls=0;const predicates=[];const inserts=[];
  const p=load(providerPath,'sendZeaburEmail, EmailConfirmationUnconfirmedError',{
   process:{env:{ZEABUR_EMAIL_API_KEY:'synthetic',ZEABUR_EMAIL_FROM:'synthetic'}},
   setTimeout:fn=>{queueMicrotask(()=>outcome==='poll abort'?controller.abort():fn());return 0},clearTimeout:()=>{},
   fetch:async()=>{
    calls++;
    if(calls===1){
     if(outcome==='post network')throw Error('offline');
     if(outcome==='post reject')return Response.json({}, {status:401});
     if(outcome==='invalid receipt')return Response.json({status:'pending'});
     if(outcome==='receipt abort')controller.abort();
     return Response.json({id:'mail-1',status:'pending'});
    }
    if(/^\d+$/.test(outcome))return Response.json({}, {status:Number(outcome)});
    if(outcome==='network')throw Error('offline');
    if(outcome==='json')return new Response('{');
    if(outcome==='query abort'){controller.abort();throw controller.signal.reason;}
    if(outcome==='late success abort')return {ok:true,json:async()=>{controller.abort();return {id:'mail-1',status:'sent'}}};
    return Response.json({id:outcome==='mismatch'?'other':'mail-1',status:outcome==='missing status'?undefined:outcome});
   },
  });
  const {persistAndSendEmailCode}=load('src/lib/auth/email-code-delivery.ts','persistAndSendEmailCode',{
   getDb:()=>({delete:()=>({where:async x=>predicates.push(x)}),insert:()=>({values:async x=>inserts.push(x)})}),
   authVerificationTokens:{identifier:'identifier',token:'token'},eq:(a,b)=>[a,b],and:(...x)=>x,...p,sendEmail:p.sendZeaburEmail,
  });
  const expiresAt=new Date('2026-10-18T10:10:00Z');
  const work=persistAndSendEmailCode({identifier:'signup:synthetic',tokenHash:'hash',expiresAt,confirmation:{signal:controller.signal,onStarted:()=>{}}});
  const rejected=['bounced','complained','post reject','invalid receipt','post network'].includes(outcome);
  if(outcome==='late success abort')await work;
  else await assert.rejects(work,error=>rejected?!(error instanceof p.EmailConfirmationUnconfirmedError):error instanceof p.EmailConfirmationUnconfirmedError);
  assert.equal(inserts.length,1);assert.equal(inserts[0].expires,expiresAt);
  assert.equal(predicates.length,rejected?2:1);
  if(rejected)assert.equal(JSON.stringify(predicates[1]),JSON.stringify([['identifier','signup:synthetic'],['token','hash']]));
  if(['poll abort','receipt abort'].includes(outcome))assert.equal(calls,1);
 });
}
