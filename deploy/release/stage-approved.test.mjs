import{test}from'node:test';import assert from'node:assert/strict';import{mkdtemp,mkdir,rm}from'node:fs/promises';import{tmpdir}from'node:os';import path from'node:path';import{Readable}from'node:stream';import{createHash}from'node:crypto';
import{downloadApproved}from'./stage-approved.mjs';import{recordVerifiedEvent}from'./ledger.mjs';import{recordSourceReceipt}from'./source-receipt.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
async function fixture(fn){
 const root=await mkdtemp(path.join(tmpdir(),'release-download-'));const ledger=path.join(root,'ledger'),inbox=path.join(root,'inbox');
 try{
 await mkdir(ledger,{mode:0o700});await mkdir(inbox,{mode:0o700});await mkdir(path.join(ledger,'sources'),{mode:0o700});
 const content=Buffer.from('synthetic');const entry={bytes:content.length,sha256:hash(content)};
 const plan={purpose:'competition-release-plan-only',executionEnabled:false,units:[{unit:'api',payload:entry,manifest:entry},{unit:'web',payload:entry,manifest:entry}]};
 const raw=Buffer.from(JSON.stringify(plan,null,2)+'\n');const policy={target:'synthetic-target',adminActorIds:['204656371','243102818'],buildSourcePolicy:{controllerSha:'a'.repeat(40)}};
 const initial={operation:'initiate',actorId:'204656371',requestId:'b'.repeat(32),releaseDigest:hash(raw),target:policy.target,expiresAt:500,runId:'1',runAttempt:1,nonce:'c'.repeat(32),envelopeSha256:'d'.repeat(64)};
 await recordVerifiedEvent(ledger,initial,policy,100);await recordVerifiedEvent(ledger,{...initial,operation:'approve',actorId:'243102818',runId:'2',nonce:'e'.repeat(32)},policy,101);
 await recordSourceReceipt(path.join(ledger,'sources'),{releaseId:initial.requestId,expiresAt:200,manifestSha256:'f'.repeat(64),actorId:initial.actorId,runId:'3',plan},'a'.repeat(40),100);
 await fn({ledger,inbox,raw,content,initial,policy});
 }finally{await rm(root,{recursive:true,force:true});}
}
test('approved download binds exact plan and all four hashes, never executes package',()=>fixture(async f=>{
 const client={getStream:async key=>({stream:Readable.from(key.endsWith('plan.json')?f.raw:f.content)})};
 const r=await downloadApproved(client,{ledgerRoot:f.ledger,inboxRoot:f.inbox,policy:f.policy,now:()=>110});assert.equal(r.downloaded,true);assert.equal(r.productionExecutionAllowed,false);
 await assert.rejects(downloadApproved(client,{ledgerRoot:f.ledger,inboxRoot:f.inbox,policy:f.policy,now:()=>110}),/EEXIST/);
}));
for(const mode of ['revoke','expire','cancel','corrupt'])test(`mid-download ${mode} stops without completion`,()=>fixture(async f=>{
 let time=110,reads=0,revocation;const controller=new AbortController();
 const client={getStream:async key=>{
 reads++;if(key.endsWith('plan.json'))return{stream:Readable.from(f.raw)};
 return{stream:Readable.from((async function*(){
 yield f.content.subarray(0,1);
 if(mode==='revoke')await (revocation=recordVerifiedEvent(f.ledger,{...f.initial,operation:'revoke',runId:'4',nonce:'1'.repeat(32)},f.policy,111));
 if(mode==='expire')time=501;if(mode==='cancel')controller.abort();
 yield mode==='corrupt'?Buffer.from('wrong'):f.content.subarray(1);
 })())};
 }};
 await assert.rejects(downloadApproved(client,{ledgerRoot:f.ledger,inboxRoot:f.inbox,policy:f.policy,now:()=>time,signal:controller.signal}),/StageDownloadStopped/);await revocation;assert.equal(reads,2);
}));

test('cancelled while awaiting plan GET destroys silent returned stream',()=>fixture(async f=>{
 const controller=new AbortController();const stream=new Readable({read(){}});
 const client={getStream:async()=>{controller.abort();return{stream};}};
 await assert.rejects(downloadApproved(client,{ledgerRoot:f.ledger,inboxRoot:f.inbox,policy:f.policy,now:()=>110,signal:controller.signal}),e=>e.name==='AbortError');
 assert.equal(stream.destroyed,true);
}));
