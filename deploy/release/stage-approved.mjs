import {open,lstat,mkdir} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {objectKey} from './transport.mjs';
import {readSourceReceipt} from './source-receipt.mjs';
import {approvedState} from './ledger.mjs';
const CAP=100*1024*1024;
async function privateDir(dir){const s=await lstat(dir);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077))throw new Error('StageDirectoryRejected');}
async function download(client,key,file,expected,cap,check,signal){
  let handle,stream;const abort=()=>stream?.destroy(new Error('DownloadAborted'));let count=0;const hash=createHash('sha256');
  try{
    handle=await open(file,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
    signal?.throwIfAborted();await check();
    stream=(await client.getStream(key)).stream;signal?.addEventListener('abort',abort,{once:true});signal?.throwIfAborted();
    for await(const chunk of stream){signal?.throwIfAborted();await check();count+=chunk.length;if(count>cap)throw new Error();hash.update(chunk);await handle.writeFile(chunk);}
    if(count!==expected.bytes||hash.digest('hex')!==expected.sha256)throw new Error();
    await handle.sync();
  }catch{throw new Error('StageDownloadStopped');}finally{signal?.removeEventListener('abort',abort);stream?.destroy?.();await handle?.close();}
}
// Downloads ONLY; no package contents are loaded/imported or executed. Failed inboxes
// remain private for inspection and cannot be silently overwritten on another run.
export async function downloadApproved(client,{ledgerRoot,inboxRoot,policy,now,signal}){
  const state=await approvedState(ledgerRoot,policy,now());await privateDir(inboxRoot);
  const deadline=AbortSignal.timeout(Math.max(1,Math.min(900000,(state.expiresAt-now())*1000)));
  signal=signal?AbortSignal.any([signal,deadline]):deadline;
  const check=async()=>{signal.throwIfAborted();const current=await approvedState(ledgerRoot,policy,now());if(current.requestId!==state.requestId||current.releaseDigest!==state.releaseDigest)throw new Error('ApprovalChanged');};
  await check();
  const source=await readSourceReceipt(path.join(ledgerRoot,'sources'),state.requestId);
  if(source.releaseDigest!==state.releaseDigest||source.controllerSha!==policy.buildSourcePolicy?.controllerSha)throw new Error('StageSourceRejected');
  const stream=(await client.getStream(objectKey(state.requestId,'plan.json'))).stream;
  const parts=[];let length=0;
  const stop=()=>stream.destroy(new Error('DownloadAborted'));signal.addEventListener('abort',stop,{once:true});
  try{await check();for await(const p of stream){await check();length+=p.length;if(length>16384)throw new Error('PlanTooLarge');parts.push(p);}}finally{signal.removeEventListener('abort',stop);stream.destroy?.();}
  const raw=Buffer.concat(parts);
  if(createHash('sha256').update(raw).digest('hex')!==state.releaseDigest)throw new Error('StagePlanMismatch');
  const plan=JSON.parse(raw);
  if(plan.executionEnabled!==false||plan.purpose!=='competition-release-plan-only'||!Array.isArray(plan.units)
    ||plan.units.length!==2||plan.units[0].unit!=='api'||plan.units[1].unit!=='web')throw new Error('StagePlanRejected');
  let total=raw.length;
  for(const u of plan.units)for(const k of ['payload','manifest']){
    const v=u[k];if(!v||!/^[a-f0-9]{64}$/.test(v.sha256)||!Number.isSafeInteger(v.bytes)||v.bytes<=0||v.bytes>(k==='manifest'?16384:CAP))throw new Error('StagePlanRejected');
    total+=v.bytes;
  }
  if(total>CAP)throw new Error('StageCapacityRejected');
  const inbox=path.join(inboxRoot,state.requestId);await mkdir(inbox,{mode:0o700});
  const h=await open(path.join(inbox,'plan.json'),'wx',0o600);try{await h.writeFile(raw);await h.sync();}finally{await h.close();}
  for(const u of plan.units){
    await mkdir(path.join(inbox,u.unit),{mode:0o700});
    for(const [name,k] of [['runtime.tar.gz','payload'],['runtime-manifest.json','manifest']]){
      await approvedState(ledgerRoot,policy,now());
      await download(client,objectKey(state.requestId,u.unit+'/'+name),path.join(inbox,u.unit,name),u[k],u[k].bytes,check,signal);
    }
  }
  const latest=await approvedState(ledgerRoot,policy,now());
  if(latest.requestId!==state.requestId||latest.releaseDigest!==state.releaseDigest)throw new Error('ApprovalChanged');
  return {state,inbox,downloaded:true,productionExecutionAllowed:false};
}
// Not called by the production receiver in this revision. Root-only fixed roots;
// no shell, user path or environment inheritance. Failure cannot yield a receipt.
export async function stageDownloaded(state){
  if(process.getuid?.()!==0||!/^[a-f0-9]{32}$/.test(state.requestId||''))throw new Error('StageRejected');
  const worker=fileURLToPath(new URL('./safe-stage.py',import.meta.url));
  return new Promise((resolve,reject)=>{
    const child=spawn('/usr/bin/python3',['-I',worker,state.requestId],{env:{PATH:'/usr/bin:/bin'},stdio:['pipe','pipe','ignore']});
    let output='';const timer=setTimeout(()=>child.kill('SIGKILL'),120000);
    child.stdout.on('data',b=>{output+=b.toString();if(output.length>4096)child.kill('SIGKILL');});
    child.once('error',()=>{clearTimeout(timer);reject(new Error('StageWorkerStopped'));});
    child.once('close',code=>{clearTimeout(timer);try{if(code!==0)throw 0;const r=JSON.parse(output);if(r.staged!==true||r.requestId!==state.requestId||r.releaseDigest!==state.releaseDigest||r.productionExecutionAllowed!==false)throw 0;resolve(r);}catch{reject(new Error('StageWorkerStopped'));}});
    child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(state));
  });
}
