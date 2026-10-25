import {open,lstat,link,unlink}from'node:fs/promises';import{constants}from'node:fs';import path from'node:path';import{createHash}from'node:crypto';import{ADMIN_ACTOR_IDS}from'./admin-gate.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
async function rootCheck(root){const s=await lstat(root);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077))throw new Error('SourceReceiptRejected');}
async function syncDir(root){const d=await open(root,constants.O_RDONLY);try{await d.sync();}finally{await d.close();}}
function idCheck(id){if(!/^[a-f0-9]{32}$/.test(id||''))throw new Error('SourceReceiptRejected');}
export async function readSourceReceipt(root,id){
 await rootCheck(root);idCheck(id);
 for(const suffix of ['lock','pending']){
  try{await lstat(path.join(root,id+'.'+suffix));}catch(e){if(e.code==='ENOENT')continue;throw new Error('SourceRecoveryRequired');}
  throw new Error('SourceRecoveryRequired');
 }
 const h=await open(path.join(root,id+'.json'),constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
 const s=await h.stat();if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077)||s.nlink!==1||s.size>4096)throw new Error('SourceReceiptRejected');
 const r=JSON.parse(await h.readFile());
 if(r.version!==1||r.requestId!==id||!['releaseDigest','sourceEnvelopeSha256'].every(k=>/^[a-f0-9]{64}$/.test(r[k]||''))
  ||!/^[a-f0-9]{40}$/.test(r.controllerSha||'')||!ADMIN_ACTOR_IDS.includes(r.actorId)||!/^[1-9][0-9]*$/.test(r.runId||'')
  ||!Number.isSafeInteger(r.verifiedAt)||r.productionExecutionAllowed!==false)throw new Error('SourceReceiptRejected');
 return r;
 }finally{await h.close();}
}
// Call only AFTER verifyRequest with the separate pinned delivery-controller policy.
// Fault hook belongs to synthetic tests; receiver never supplies it. A crash lock is
// never automatically removed, even if the signed source JWT has since expired.
export async function recordSourceReceipt(root,verified,controllerSha,now,fault=()=>{}){
 await rootCheck(root);idCheck(verified.releaseId);
 if(verified.expiresAt<=now||!/^[a-f0-9]{40}$/.test(controllerSha||''))throw new Error('SourceReceiptRejected');
 const receipt={version:1,requestId:verified.releaseId,releaseDigest:hash(Buffer.from(JSON.stringify(verified.plan,null,2)+'\n')),
   sourceEnvelopeSha256:verified.manifestSha256,controllerSha,actorId:verified.actorId,runId:verified.runId,verifiedAt:now,productionExecutionAllowed:false};
 try{const old=await readSourceReceipt(root,verified.releaseId);for(const k of Object.keys(receipt))if(k!=='verifiedAt'&&receipt[k]!==old[k])throw new Error('SourceReceiptConflict');return old;}
 catch(e){if(e.code!=='ENOENT')throw e;}
 const base=path.join(root,verified.releaseId);
 let lock;
 try{
  lock=await open(base+'.lock',constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  await lock.sync();await syncDir(root);await fault('locked');
  const h=await open(base+'.pending',constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{await h.writeFile(JSON.stringify(receipt)+'\n');await h.sync();}finally{await h.close();}
  await fault('written');
  await link(base+'.pending',base+'.json');await syncDir(root);await fault('published');
  await unlink(base+'.pending');await syncDir(root);await unlink(base+'.lock');await syncDir(root);
  return receipt;
 }catch{throw new Error('SourceReceiptStopped');}finally{await lock?.close();}
}
