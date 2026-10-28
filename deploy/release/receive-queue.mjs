import path from 'node:path';
import {readSourceReceipt,recordSourceReceipt} from './source-receipt.mjs';
import { PREFIX } from './transport.mjs';
import { verifyRequest, verifyApproval } from './verify-request.mjs';
import { recordVerifiedEvent, recordedRuns } from './ledger.mjs';
async function bytes(client, key, cap) {
  const { stream } = await client.getStream(key);
  const chunks=[]; let count=0;
  try { for await (const chunk of stream) { count+=chunk.length;if(count>cap)throw new Error('QueueObjectTooLarge');chunks.push(chunk); } }
  finally { stream.destroy?.(); }
  return Buffer.concat(chunks);
}
// Bounded read/verify/receipt only. Never install, switch, invoke SQL or run a backup.
export async function receiveQueue({client, policy, jwks, ledgerRoot, now = () => Math.floor(Date.now()/1000)}) {
  const objects=[];let marker;
  for(let page=0;page<4;page++) {
    const result=await client.list({prefix:PREFIX,'max-keys':100,...(marker?{marker}: {})});
    if(!Array.isArray(result.objects)) {if(result.objects===undefined&&!result.isTruncated)break;throw new Error('QueueListRejected');}
    objects.push(...result.objects);
    if(objects.length>400)throw new Error('QueueLimitReached');
    if(!result.isTruncated)break;
    if(page===3 || typeof result.nextMarker!=='string' || !result.nextMarker.startsWith(PREFIX)
      || result.nextMarker===marker)throw new Error('QueueLimitReached');
    marker=result.nextMarker;
  }
  const names=new Set(objects.map(o=>o.name));
  objects.sort((a,b)=>Date.parse(a.lastModified)-Date.parse(b.lastModified));
  const recorded=await recordedRuns(ledgerRoot);
  let accepted=0,rejected=0,skipped=0,sourcesVerified=0;
  if(policy.buildSourcePolicy){
    for(const object of objects){
      const match=/^_competition-releases\/v1\/([a-f0-9]{32})\/source\.json$/.exec(object.name);
      if(!match)continue;
      try{await readSourceReceipt(path.join(ledgerRoot,'sources'),match[1]);continue;}catch(e){if(e.code!=='ENOENT')throw e;}
      const jwtKey=PREFIX+match[1]+'/source.jwt';if(!names.has(jwtKey))continue;
      if(sourcesVerified>=3)throw new Error('SourceBatchLimitReached');
      let verified;
      try{verified=verifyRequest({manifestBytes:await bytes(client,object.name,16384),token:(await bytes(client,jwtKey,32768)).toString('utf8'),jwks,policy:policy.buildSourcePolicy,now:now()});}
      catch{rejected++;if(rejected>=10)throw new Error('QueueBatchLimitReached');continue;}
      if(verified.releaseId!==match[1])throw new Error('SourcePathMismatch');
      await recordSourceReceipt(path.join(ledgerRoot,'sources'),verified,policy.buildSourcePolicy.controllerSha,now());sourcesVerified++;
    }
  }
  for(const object of objects) {
    const match=/^_competition-releases\/v1\/([a-f0-9]{32})\/events\/([1-9][0-9]*)\.json$/.exec(object.name);
    if(!match)continue;
    const modified=Date.parse(object.lastModified);
    if(!Number.isFinite(modified))throw new Error('QueueListRejected');
    if(modified/1000 < now()-900){skipped++;continue;}
    if(recorded.has(match[2])){skipped++;continue;}
    const jwtKey=object.name.slice(0,-5)+'.jwt'; if(!names.has(jwtKey)){skipped++;continue;}
    if(accepted+rejected>=10)throw new Error('QueueBatchLimitReached');
    const manifestBytes=await bytes(client,object.name,16384);
    const token=(await bytes(client,jwtKey,32768)).toString('utf8');
    let event;
    try {
      event=verifyApproval({manifestBytes,token,jwks,policy,now:now()});
      if(event.requestId!==match[1] || event.runId!==match[2])throw new Error();
    }catch{rejected++;continue;}
    // A signed approval names a digest, not mutable latest. Check plan bytes exist
    // and match that digest before recording; payload staging remains separate.
    const plan=await bytes(client,PREFIX+event.requestId+'/plan.json',16384);
    const {createHash}=await import('node:crypto');
    if(createHash('sha256').update(plan).digest('hex')!==event.releaseDigest)throw new Error('QueuePlanMismatch');
    if(policy.buildSourcePolicy){const source=await readSourceReceipt(path.join(ledgerRoot,'sources'),event.requestId);if(source.releaseDigest!==event.releaseDigest||source.controllerSha!==policy.buildSourcePolicy.controllerSha)throw new Error('SourceReceiptMismatch');}
    await recordVerifiedEvent(ledgerRoot,event,policy,now());
    recorded.add(event.runId);accepted++;
  }
  return {accepted,rejected,skipped,...(policy.buildSourcePolicy?{sourcesVerified}:{}),productionExecutionAllowed:false};
}
