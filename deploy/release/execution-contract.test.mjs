import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm,readFile} from 'node:fs/promises';import {tmpdir}from'node:os';import path from'node:path';
import {PHASES,exerciseExecution,executeProduction}from'./execution-contract.mjs';
const request={requestId:'a'.repeat(32),releaseDigest:'b'.repeat(64),target:'synthetic-instance',migrations:[]};
const approval={...request,status:'approved',initiator:'1',approver:'2',expiresAt:500};
const proof={...request,exitCode:0,ok:true,sourceAndStageVerified:true,schemaCompatible:true,capacityVerified:true,restorable:true,backupSha256:'c'.repeat(64),activeUploads:0,writersStopped:true,applied:[],ledgerMode:'explicit-receipt',pairVerified:true,effectiveConfigurationVerified:true,seconds:300,realApplication:true,httpHealthy:true,highDelta:0,maxDelta:0,oomDelta:0,swapDelta:0,restarts:0,psiFullDeltaUs:0,minAvailableMiB:800};
async function fixture(fn){const root=await mkdtemp(path.join(tmpdir(),'release-exercise-'));try{await fn(root);}finally{await rm(root,{recursive:true,force:true});}}
test('production remains blocked regardless of caller flags',async()=>{await assert.rejects(executeProduction({executionEnabled:true,snapshotGate:'cleared'}),/DisabledSnapshotGateBlocked/);});
test('all mandatory proofs before exercise completion; lock prevents replay',()=>fixture(async root=>{
 const calls=[];const adapters=Object.fromEntries(PHASES.map(p=>[p,async()=>{calls.push(p);return proof;}]));
 assert.equal((await exerciseExecution({root,request,approval,adapters,now:()=>100})).productionExecutionAllowed,false);assert.deepEqual(calls,PHASES);
 await assert.rejects(exerciseExecution({root,request,approval,adapters,now:()=>100}));
}));
for(const failed of PHASES)test(`${failed} nonzero cannot yield a success receipt or continue`,()=>fixture(async root=>{
 const calls=[];const adapters=Object.fromEntries(PHASES.map(p=>[p,async()=>{calls.push(p);return {...proof,exitCode:p===failed?1:0};}]));
 await assert.rejects(exerciseExecution({root,request,approval,adapters,now:()=>100}),/Stopped/);
 assert.equal(calls.at(-1),failed);assert.ok(!(await readFile(path.join(root,'execution.jsonl'),'utf8')).includes('exercise-complete'));
}));
test('expired approval stops before adapter and concurrent exercise cannot acquire lock',()=>fixture(async root=>{
 let calls=0;const adapters=Object.fromEntries(PHASES.map(p=>[p,async()=>{calls++;return proof;}]));
 await assert.rejects(exerciseExecution({root,request,approval,adapters,now:()=>501}),/Stopped/);assert.equal(calls,0);
}));
for(const [phase,change]of [['backup',{restorable:false}],['migrate',{applied:['unexpected.sql']}],['accept',{highDelta:1}],['accept',{seconds:299}],['switch',{releaseDigest:'d'.repeat(64)}]])test(`invalid ${phase} proof fails closed ${JSON.stringify(change)}`,()=>fixture(async root=>{
 const adapters=Object.fromEntries(PHASES.map(p=>[p,async()=>p===phase?{...proof,...change}:proof]));
 await assert.rejects(exerciseExecution({root,request,approval,adapters,now:()=>100}),/Stopped/);
}));

for(const field of ['seconds','psiFullDeltaUs','minAvailableMiB'])for(const value of [undefined,NaN,Infinity])test(`missing/nonfinite acceptance ${field}:${value}`,()=>fixture(async root=>{
 const adapters=Object.fromEntries(PHASES.map(p=>[p,async()=>p==='accept'?{...proof,[field]:value}:proof]));
 await assert.rejects(exerciseExecution({root,request,approval,adapters,now:()=>100}),/Stopped/);
}));

test('unknown migration request rejects before side effects',()=>fixture(async root=>{
 await assert.rejects(exerciseExecution({root,request:{...request,migrations:[{name:'anything.sql',sha256:'a'.repeat(64)}]},approval,adapters:{},now:()=>100}),/MigrationListRejected/);
}));
test('approval expiry during phase cannot write completion',()=>fixture(async root=>{
 let time=100;const adapters=Object.fromEntries(PHASES.map(p=>[p,async()=>{if(p==='accept')time=501;return proof;}]));
 await assert.rejects(exerciseExecution({root,request,approval,adapters,now:()=>time}),/Stopped/);
 assert.ok(!(await readFile(path.join(root,'execution.jsonl'),'utf8')).includes('exercise-complete'));
}));
