import{createHash}from'node:crypto';
import {test} from 'node:test';import assert from 'node:assert/strict';
import {invokeFixed,readFixedResult,ecsClient} from './cloud-command.mjs';
const c={cloudInvocationEnabled:true,region:'cn-heyuan',commandId:'c-synthetic',instanceId:'i-synthetic'};
test('SDK constructs using synthetic STS without network',async()=>{assert.equal(typeof(await ecsClient({accessKeyId:'test',accessKeySecret:'test',stsToken:'test'})).invoke,'function');});
test('fixed command only, Once and no parameters; disabled default',async()=>{
 let calls=0;const client={invoke:async p=>{calls++;assert.deepEqual(p,{regionId:c.region,commandId:c.commandId,instanceId:[c.instanceId],repeatMode:'Once',username:'root',clientToken:createHash('sha256').update('competition-receiver-v1:'+'a'.repeat(32)+':10').digest('hex'),timeout:1200});return {invokeId:'t-synthetic'};}};
 await assert.rejects(invokeFixed(client,{...c,cloudInvocationEnabled:false},'a'.repeat(32),'10'),/Disabled/);assert.equal(calls,0);
 assert.equal((await invokeFixed(client,c,'a'.repeat(32),'10')).productionExecutionAllowed,false);assert.equal(calls,1);
});
test('ambiguous invocation has one attempt, no response/exception leakage',async()=>{
 let n=0;await assert.rejects(invokeFixed({invoke:async()=>{n++;throw new Error('secret');}},c,'a'.repeat(32),'10'),e=>e.message==='CloudInvocationOutcomeUncertain');assert.equal(n,1);
});
test('nonzero and unknown statuses never claim success; raw output is dropped',async()=>{
 for(const [status,code]of [['Success',78],['Failed',1],['Running',0],['Unknown-provider-value',0],['Success',0]]){
 const result=await readFixedResult({result:async()=>({invocation:{invocationResults:{invocationResult:[{commandId:c.commandId,instanceId:c.instanceId,invokeId:'t-synthetic',invocationStatus:status,exitCode:code,output:'secret'}]}}})},c,'t-synthetic');
 assert.equal(result.commandCompleted,status==='Success'&&code===0);assert.equal(result.productionExecutionAllowed,false);assert.ok(!JSON.stringify(result).includes('secret'));
 }
});

test('idempotency is stable within one run and distinct across peer approval/revoke runs',async()=>{
 const seen=new Map();let calls=0;const client={invoke:async p=>{if(!seen.has(p.clientToken))seen.set(p.clientToken,'t-synthetic'+(++calls));return{invokeId:seen.get(p.clientToken)};}};
 const first=await invokeFixed(client,c,'a'.repeat(32),'10');
 assert.deepEqual(await invokeFixed(client,c,'a'.repeat(32),'10'),first);
 const peer=await invokeFixed(client,c,'a'.repeat(32),'11');assert.notEqual(peer.invokeId,first.invokeId);
 const revoked=await invokeFixed(client,c,'a'.repeat(32),'12');assert.notEqual(revoked.invokeId,peer.invokeId);assert.equal(calls,3);
});
