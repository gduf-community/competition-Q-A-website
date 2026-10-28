import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { test } from 'node:test';

class EmailConfirmationUnconfirmedError extends Error {}
const payload = { to:['synthetic@example.invalid'], subject:'synthetic', html:'synthetic', text:'synthetic' };
const CHANNEL = { id: 'resend-a', apiKey: 'synthetic-key', from: 'sender@example.invalid' };
function load(path, names, mocks) {
  const source = readFileSync(new URL('../../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n').replace(/^import[\s\S]*?;\n/gm, '').replace(/\bexport /g, '');
  return vm.runInNewContext(stripTypeScriptTypes(source) + `\n({${names}})`, { AbortSignal, EmailConfirmationUnconfirmedError, ...mocks });
}
function provider(responses, overrides = {}) {
  const calls=[]; const deadlines=[];
  const mocks = {
    EmailMisconfiguredError: class extends Error {},
    AbortSignal:{any:AbortSignal.any.bind(AbortSignal),timeout:ms=>{deadlines.push(ms);return new AbortController().signal}},
    randomUUID:()=> 'synthetic-idempotency-key',
    delay:async(ms,unused,{signal})=>{assert.equal(ms,1000);signal.throwIfAborted()},
    fetch:async(url,options)=>{
      calls.push({url,options});
      const item=responses.shift();
      assert.ok(item,'unexpected retry');
      if(typeof item==='function')return item(options);
      if(item instanceof Error)throw item;
      return Response.json(item[1],{status:item[0]});
    },...overrides,
  };
  return {calls,deadlines,...load('src/lib/server/email/resend-email.ts','sendResendEmail,EmailQuotaExceededError',mocks)};
}
const confirm=()=>({signal:new AbortController().signal});
test('explicit provider selection preserves default Zeabur and never falls back',async()=>{
  for(const name of [undefined,'zeabur','resend','typo']) {
    const calls=[];
    const {sendEmail}=load('src/lib/server/email/email-provider.ts','sendEmail',{
      process:{env:{EMAIL_PROVIDER:name}}, sendZeaburEmail:async()=>{calls.push('zeabur')},sendResendEmailViaChannels:async()=>{calls.push('resend');throw Error('quota')},
    });
    if(name==='resend'||name==='typo')await assert.rejects(sendEmail(payload));else await sendEmail(payload);
    assert.deepEqual(calls,name==='typo'?[]:[name||'zeabur']);
  }
});
test('one POST receipt is acceptance only for reset flow; endpoint/body/headers fixed',async()=>{
  const p=provider([[200,{id:'mail-1'}]]);
  await p.sendResendEmail(payload,CHANNEL);
  assert.equal(p.calls.length,1);assert.deepEqual(p.deadlines,[25000]);
  const {url,options}=p.calls[0];assert.equal(url,'https://api.resend.com/emails');
  assert.equal(options.method,'POST');assert.equal(options.redirect,'error');assert.equal(options.cache,'no-store');
  assert.equal(options.headers.Authorization,'Bearer synthetic-key');assert.equal(options.headers['Idempotency-Key'],'synthetic-idempotency-key');
  assert.deepEqual(JSON.parse(options.body),{from:'sender@example.invalid',...payload});
});
for(const state of ['sent','delivered','opened','clicked'])test(`registration requires matching-ID ${state} confirmation`,async()=>{
 const p=provider([[200,{id:'mail-1'}],[200,{id:'mail-1',last_event:state}]]);
 await p.sendResendEmail(payload,CHANNEL,confirm());assert.equal(p.calls.length,2);assert.equal(p.calls[1].url,'https://api.resend.com/emails/mail-1');
 assert.equal(p.calls[1].options.redirect,'error');assert.equal(p.calls[1].options.signal,p.calls[0].options.signal);
});
for(const state of ['queued','delivery_delayed'])test(`${state} does not claim sent`,async()=>{
 const p=provider([[200,{id:'mail-1'}],[200,{id:'mail-1',last_event:state}],[200,{id:'mail-1',last_event:'sent'}]]);
 await p.sendResendEmail(payload,CHANNEL,confirm());assert.equal(p.calls.length,3);
});
const cases=[
 ['daily quota',[[429,{name:'daily_quota_exceeded',message:'SECRET'}]],false],
 ['monthly quota',[[429,{name:'monthly_quota_exceeded',message:'SECRET'}]],false],
 ['rate limit',[[429,{name:'rate_limit_exceeded'}]],false],
 ...[400,401,403,404,422].map(status=>[`reject ${status}`,[[status,{message:'SECRET'}]],false]),
 ...[408,409,500,503].map(status=>[`uncertain ${status}`,[[status,{message:'SECRET'}]],true]),
 ['network',[Error('SECRET')],true],['malformed receipt',[[200,{}]],true],
 ['bad JSON',[()=>new Response('{SECRET')],true],
 ['no query permission',[[200,{id:'mail-1'}],[403,{message:'SECRET'}]],true],
 ['query throttled',[[200,{id:'mail-1'}],[429,{}]],true],
 ['query mismatch',[[200,{id:'mail-1'}],[200,{id:'other',last_event:'sent'}]],true],
 ['unknown state',[[200,{id:'mail-1'}],[200,{id:'mail-1',last_event:'unknown'}]],true],
 ...['bounced','failed','suppressed','canceled','complained'].map(state=>[state,[[200,{id:'mail-1'}],[200,{id:'mail-1',last_event:state}]],false]),
];
for(const [label,responses,uncertain] of cases)test(`${label}: preserve only uncertain code; no resend or raw provider leak`,async()=>{
 const p=provider(responses);const deletes=[];const inserts=[];
 const {persistAndSendEmailCode}=load('src/lib/auth/email-code-delivery.ts','persistAndSendEmailCode',{
   getDb:()=>({delete:()=>({where:async x=>deletes.push(x)}),insert:()=>({values:async x=>inserts.push(x)})}),
   authVerificationTokens:{identifier:'identifier',token:'token'},eq:(a,b)=>[a,b],and:(...x)=>x,
   sendEmail:(p2,conf,sig)=>p.sendResendEmail(p2,CHANNEL,conf,sig),
 });
 const expiry=new Date('2026-10-21T12:10:00Z');
 await assert.rejects(persistAndSendEmailCode({...payload,email:payload.to[0],identifier:'synthetic',tokenHash:'hash',expiresAt:expiry,confirmation:{...confirm(),onStarted:()=>{}}}),error=>{
   assert.equal(error instanceof EmailConfirmationUnconfirmedError,uncertain);assert.doesNotMatch(String(error),/SECRET|synthetic-key|example.invalid/);return true;
 });
 assert.equal(inserts.length,1);assert.equal(inserts[0].expires,expiry);assert.equal(deletes.length,uncertain?1:2);
 if(!uncertain)assert.equal(JSON.stringify(deletes[1]),JSON.stringify([['identifier','synthetic'],['token','hash']]));
 assert.equal(p.calls.filter(c=>c.options.method==='POST').length,1);
});
for(const missing of ['apiKey','from'])test(`missing channel ${missing} fails before sending`,async()=>{
 const channel={id:'resend-a',apiKey:'synthetic',from:'synthetic'};delete channel[missing];const p=provider([]);
 await assert.rejects(p.sendResendEmail(payload,channel));assert.equal(p.calls.length,0);
});
test('already canceled request never sends',async()=>{
 const p=provider([]);const c=new AbortController();c.abort();
 await assert.rejects(p.sendResendEmail(payload,CHANNEL,undefined,c.signal));assert.equal(p.calls.length,0);
});
for(const phase of ['send','delay','query','late query'])test(`${phase} cancellation stays unconfirmed and stops further calls`,async()=>{
 const c=new AbortController();let delays=0;
 const p=provider([
   ...(phase==='send'?[()=>{c.abort();throw Error('SECRET')}]:[[200,{id:'mail-1'}]]),
   ...(phase==='query'?[()=>{c.abort();throw Error('SECRET')}]:phase==='late query'?[()=>{c.abort();return Response.json({id:'mail-1',last_event:'sent'})}]:[]),
 ],{delay:async()=>{delays++;if(phase==='delay')c.abort();c.signal.throwIfAborted()}});
 await assert.rejects(p.sendResendEmail(payload,CHANNEL,{signal:c.signal}),EmailConfirmationUnconfirmedError);
 assert.equal(p.calls.length,['query','late query'].includes(phase)?2:1);assert.ok(delays<=1);
});
test('25 second internal deadline covers reset POST without caller signal',async()=>{
 const c=new AbortController();
 const p=provider([({signal})=>new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason),{once:true});queueMicrotask(()=>c.abort())})],{
   AbortSignal:{any:AbortSignal.any.bind(AbortSignal),timeout:ms=>{assert.equal(ms,25000);return c.signal}},
 });
 await assert.rejects(p.sendResendEmail(payload,CHANNEL),EmailConfirmationUnconfirmedError);assert.equal(p.calls.length,1);
});

test('forgot-password unknown, accepted and uncertain accounts share response; guard and cooldown retained',async()=>{
 const outputs=[];
 for(const outcome of ['unknown','accepted','uncertain']) {
  const calls=[];const logs=[];const events=[];
  const chain={trim(){return this},toLowerCase(){return this},email(){return this}};
  const req=new Request('https://synthetic.invalid/api/auth/forgot-password',{method:'POST',body:JSON.stringify({email:'synthetic@example.invalid'})});
  const {POST}=load('src/app/api/auth/forgot-password/route.ts','POST',{
   NextResponse:Response,URL,process:{env:{}},
   z:{string:()=>chain,object:()=>({parse:x=>x}),ZodError:class extends Error{}},
   withApiGuard:async(r,options,cb)=>{assert.equal(options.scope,'api:auth:forgot-password');calls.push('guard');return cb({request:r})},
   isDatabaseConfigured:()=>true,getDb:()=>({query:{users:{findFirst:async()=>outcome==='unknown'?null:{id:'synthetic-user',passwordHash:'synthetic',status:'active'}}}}),
   users:{},eq:()=>{},or:()=>{},hashEmailLookup:()=>'',hashSecurityIdentifier:()=>'',resolveClientIp:()=>'',
   reportEvent:async x=>events.push(x.eventType),enforceRateLimit:async()=>calls.push('limit'),RateLimitExceededError:class extends Error{},
   resolveForgotPasswordDailyLimit:()=>5,resolveForgotPasswordDailyLimitTimezone:()=> 'UTC',resolveDayKeyInTimezone:()=> '2026-10-21',
   createPasswordResetCode:()=>({rawCode:'000000',tokenHash:'synthetic',expiresAt:new Date(),expireMinutes:10}),buildPasswordResetIdentifier:()=> 'synthetic',
   persistAndSendEmailCode:async input=>{calls.push('delivery');assert.equal(input.signal,req.signal);if(outcome==='uncertain')throw new EmailConfirmationUnconfirmedError()},
   console:{error:(...args)=>logs.push(args)},
  });
  const response=await POST(req);assert.equal(response.status,200);outputs.push(await response.text());
  assert.deepEqual(calls,outcome==='unknown'?['guard','limit','limit']:['guard','limit','limit','delivery']);
  assert.equal(events.includes('auth.password_reset.sent'),outcome==='accepted');
  assert.doesNotMatch(JSON.stringify(logs),/synthetic-user|example.invalid/);
 }
 assert.equal(new Set(outputs).size,1);
});

for (const quota of ['daily_quota_exceeded','monthly_quota_exceeded']) test(`register ${quota} produces friendly terminal failure and retains transport headers`,async()=>{
 const p=provider([[429,{name:quota,message:'SECRET'}]]);let deletes=0;
 const delivery=load('src/lib/auth/email-code-delivery.ts','persistAndSendEmailCode',{
   getDb:()=>({delete:()=>({where:async()=>deletes++}),insert:()=>({values:async()=>{}})}),authVerificationTokens:{},eq:()=>{},and:()=>{},sendEmail:(p2,conf,sig)=>p.sendResendEmail(p2,CHANNEL,conf,sig),
 });
 const globals={URL,Request,Response,Headers,ReadableStream,TextEncoder,AbortController,setTimeout,clearTimeout};
 const helper=load('src/lib/auth/email-code-response.ts','emailCodeResponse',globals);
 const {applyHeaderPolicy}=load('src/lib/security/header-policy.ts','applyHeaderPolicy',globals);
 const chain={trim(){return this},toLowerCase(){return this},email(){return this}};
 const {POST}=load('src/app/api/auth/register/send-code/route.ts','POST',{
   ...globals,NextResponse:Response,eq:()=>{},or:()=>{},z:{string:()=>chain,object:()=>({parse:x=>x}),ZodError:class extends Error{}},
   buildSignupEmailCodeIdentifier:()=> 'synthetic',createSignupEmailCode:()=>({rawCode:'000000',tokenHash:'synthetic',expiresAt:new Date(),expireMinutes:10}),resolveSignupEmailCodeDailyLimit:()=>5,
   resolveDayKeyInTimezone:()=> '2026-10-21',getDb:()=>({query:{users:{findFirst:async()=>null}}}),isDatabaseConfigured:()=>true,users:{},reportEvent:async()=>{},
   secureResponse:(r,policy)=>applyHeaderPolicy(r,true,policy),withApiGuard:async(r,o,cb)=>applyHeaderPolicy(await cb({request:r}),true,'privateNoStore'),
   hashEmailLookup:()=>'',enforceRateLimit:async()=>{},RateLimitExceededError:class extends Error{},hashSecurityIdentifier:()=>'',resolveClientIp:()=>'',console:{error:()=>assert.fail('no raw quota logging')},
   ...delivery,...helper,EmailQuotaExceededError:p.EmailQuotaExceededError,
 });
 const response=await POST(new Request('https://synthetic.invalid',{method:'POST',headers:{accept:'application/x-ndjson'},body:JSON.stringify({email:payload.to[0]})}));
 const rows=(await response.text()).trim().split('\n').map(JSON.parse);
 assert.deepEqual(rows.map(x=>x.state),['sending','failed']);assert.equal(rows[1].status,503);assert.equal(rows[1].reason,'email_quota_exceeded');assert.match(rows[1].message,/免费额度已用完/);
 assert.equal(deletes,2);assert.equal(p.calls.length,1);assert.match(response.headers.get('cache-control'),/no-transform/);assert.equal(response.headers.get('x-content-type-options'),'nosniff');
});
