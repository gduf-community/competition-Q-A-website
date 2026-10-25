import{test}from'node:test';import assert from'node:assert/strict';import{mkdtemp,rm,writeFile,symlink}from'node:fs/promises';import{tmpdir}from'node:os';import path from'node:path';import{recordSourceReceipt,readSourceReceipt}from'./source-receipt.mjs';
const v={releaseId:'a'.repeat(32),expiresAt:200,manifestSha256:'b'.repeat(64),actorId:'204656371',runId:'1',plan:{executionEnabled:false}};
test('verified source receipt durable/replay-idempotent, digest/controller mismatch refuses overwrite',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'source-receipt-'));
 try{const r=await recordSourceReceipt(root,v,'c'.repeat(40),100);assert.deepEqual(await readSourceReceipt(root,v.releaseId),r);
 assert.deepEqual(await recordSourceReceipt(root,v,'c'.repeat(40),101),r);
 await assert.rejects(recordSourceReceipt(root,{...v,manifestSha256:'d'.repeat(64)},'c'.repeat(40),101),/Conflict/);
 await assert.rejects(recordSourceReceipt(root,v,'c'.repeat(40),201),/Rejected/);
 }finally{await rm(root,{recursive:true,force:true});}
});
for(const phase of ['locked','written','published'])test(`source crash ${phase} remains recovery-blocked, never partial success`,async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'source-crash-'));
 try{
 await assert.rejects(recordSourceReceipt(root,v,'c'.repeat(40),100,p=>{if(p===phase)throw new Error('synthetic');}),/Stopped/);
 await assert.rejects(readSourceReceipt(root,v.releaseId),/RecoveryRequired/);
 await assert.rejects(recordSourceReceipt(root,v,'c'.repeat(40),101),/RecoveryRequired/);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('concurrent source receipt writers cannot both publish',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'source-race-'));
 try{const result=await Promise.allSettled([recordSourceReceipt(root,v,'c'.repeat(40),100),recordSourceReceipt(root,{...v,runId:'2'},'c'.repeat(40),100)]);
 assert.equal(result.filter(x=>x.status==='fulfilled').length,1);assert.ok(['1','2'].includes((await readSourceReceipt(root,v.releaseId)).runId));
 }finally{await rm(root,{recursive:true,force:true});}
});
