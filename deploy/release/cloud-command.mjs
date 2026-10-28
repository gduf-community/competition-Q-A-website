import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export async function ecsClient(credentials) {
  if (!['accessKeyId','accessKeySecret','stsToken'].every(k=>typeof credentials[k]==='string'&&credentials[k])) throw new Error('CloudIdentityRejected');
  const sdk = require('@alicloud/ecs20140526');
  const client = new sdk.default({accessKeyId:credentials.accessKeyId,accessKeySecret:credentials.accessKeySecret,
    securityToken:credentials.stsToken,endpoint:'ecs.cn-heyuan.aliyuncs.com',protocol:'https',regionId:'cn-heyuan',
    retryOptions:{retryable:false},connectTimeout:10000,readTimeout:10000});
  const runtime={connectTimeout:10000,readTimeout:10000,ignoreSSL:false};
  return {
    invoke:async params=>(await client.invokeCommandWithOptions(new sdk.InvokeCommandRequest(params),runtime)).body,
    result:async params=>(await client.describeInvocationResultsWithOptions(new sdk.DescribeInvocationResultsRequest(params),runtime)).body,
  };
}
function fixed(contract) {
  if(contract.cloudInvocationEnabled!==true || contract.region!=='cn-heyuan'
    || !/^c-[a-zA-Z0-9]+$/.test(contract.commandId||'') || !/^i-[a-zA-Z0-9]+$/.test(contract.instanceId||'')) throw new Error('CloudCommandDisabled');
}
// No user command, parameters, scheduling, arbitrary endpoint or automatic retry.
// Ambiguous InvokeCommand outcomes MUST be investigated by clientToken before another invocation.
export async function invokeFixed(client, contract, requestId,runId) {
  fixed(contract);if(!/^[a-f0-9]{32}$/.test(requestId||'')||!/^[1-9][0-9]*$/.test(runId||''))throw new Error('RequestRejected');
  try {
    const r=await client.invoke({regionId:contract.region,commandId:contract.commandId,instanceId:[contract.instanceId],
      repeatMode:'Once',username:'root',clientToken:createHash('sha256').update('competition-receiver-v1:'+requestId+':'+runId).digest('hex'),timeout:1200});
    if(!/^t-[a-zA-Z0-9]+$/.test(r?.invokeId||''))throw new Error();
    return {invokeId:r.invokeId,productionExecutionAllowed:false};
  }catch{throw new Error('CloudInvocationOutcomeUncertain');}
}
export async function readFixedResult(client,contract,invokeId) {
  fixed(contract);if(!/^t-[a-zA-Z0-9]+$/.test(invokeId||''))throw new Error('InvocationRejected');
  try {
    const r=await client.result({regionId:contract.region,commandId:contract.commandId,instanceId:contract.instanceId,invokeId,
      includeHistory:false,maxResults:1,contentEncoding:'Base64'});
    const rows=r?.invocation?.invocationResults?.invocationResult;
    if(!Array.isArray(rows)||rows.length!==1||r.invocation.nextToken)throw new Error();
    const x=rows[0];
    if(x.commandId!==contract.commandId||x.instanceId!==contract.instanceId||x.invokeId!==invokeId)throw new Error();
    const status=['Pending','Running','Success','Failed','Stopped','Stopping','TimedOut','Invalid','Aborted'].includes(x.invocationStatus)?x.invocationStatus:'Unknown';
    // Never expose output/errorInfo; exit0 is command completion, NOT a deployment receipt.
    return {status,exitCode:Number.isInteger(x.exitCode)?x.exitCode:null,commandCompleted:status==='Success'&&x.exitCode===0,
      productionExecutionAllowed:false};
  }catch{throw new Error('CloudResultRejected');}
}
