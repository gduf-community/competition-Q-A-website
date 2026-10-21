// Strict transaction boundary for an eventual target adapter. This module contains
// no production commands. Do not enable production by changing a policy boolean.
import {migrations} from './release-plan.mjs';
import {open,lstat} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
export const PHASES=Object.freeze(['preflight','backup','drain','migrate','switch','accept']);
export async function executeProduction(){throw new Error('ProductionDisabledSnapshotGateBlocked');}
function identity(x,request){return x?.requestId===request.requestId&&x.releaseDigest===request.releaseDigest&&x.target===request.target;}
function validateProof(phase,p,request){
  if(!identity(p,request)||p.exitCode!==0||p.ok!==true)throw new Error('PhaseProofRejected');
  if(phase==='preflight'&&(p.sourceAndStageVerified!==true||p.schemaCompatible!==true||p.capacityVerified!==true))throw new Error('PreflightRejected');
  if(phase==='backup'&&(p.restorable!==true||!/^[a-f0-9]{64}$/.test(p.backupSha256||'')))throw new Error('BackupRejected');
  if(phase==='drain'&&(p.activeUploads!==0||p.writersStopped!==true))throw new Error('DrainRejected');
  if(phase==='migrate'&&(JSON.stringify(p.applied)!==JSON.stringify(request.migrations)||p.ledgerMode!=='explicit-receipt'))throw new Error('MigrationRejected');
  if(phase==='switch'&&(p.pairVerified!==true||p.effectiveConfigurationVerified!==true))throw new Error('SwitchRejected');
  if(phase==='accept'&&(!Number.isFinite(p.seconds)||p.seconds<300||p.realApplication!==true||p.httpHealthy!==true||p.highDelta!==0||p.maxDelta!==0||p.oomDelta!==0||p.swapDelta!==0||p.restarts!==0||!Number.isSafeInteger(p.psiFullDeltaUs)||p.psiFullDeltaUs<0||p.psiFullDeltaUs>1000000||!Number.isFinite(p.minAvailableMiB)||p.minAvailableMiB<512))throw new Error('AcceptanceRejected');
}
// A synthetic exercise of the same proof contract, never a hidden production route.
// Namespaced target is mandatory; there is no CLI or environment toggle for this.
export async function exerciseExecution({root,request,approval,adapters,now}){
  if(!request.target?.startsWith('synthetic-')||!/^[a-f0-9]{32}$/.test(request.requestId||'')
    ||!/^[a-f0-9]{64}$/.test(request.releaseDigest||'')||!Array.isArray(request.migrations)
    ||!identity(approval,request)||approval.status!=='approved'||approval.initiator===approval.approver)throw new Error('ExerciseRejected');
  if(request.migrations.length && JSON.stringify(request.migrations.map(x=>[x?.name,x?.sha256]))!==JSON.stringify(migrations))throw new Error('MigrationListRejected');
  request=Object.freeze({...request,migrations:Object.freeze(structuredClone(request.migrations))});
  const s=await lstat(root);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077))throw new Error('ExerciseRejected');
  const lock=await open(path.join(root,'execution.lock'),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  const journal=await open(path.join(root,'execution.jsonl'),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  const record=async data=>{await journal.writeFile(JSON.stringify(data)+'\n');await journal.sync();};
  let phase='none';
  try{
    for(phase of PHASES){
      if(now()>=approval.expiresAt)throw new Error('ApprovalExpired');
      // Write intent before each side effect. A crash never retries it automatically.
      await record({phase,state:'started',requestId:request.requestId,releaseDigest:request.releaseDigest});
      const proof=await adapters[phase](Object.freeze({...request}));
      if(now()>=approval.expiresAt)throw new Error('ApprovalExpired');
      validateProof(phase,proof,request);
      await record({phase,state:'verified'});
    }
    await record({state:'exercise-complete',productionExecutionAllowed:false});
    return {exercised:true,productionExecutionAllowed:false};
  }catch{
    await record({phase,state:'stopped',recovery:'read-only-review-required',productionExecutionAllowed:false});
    throw new Error('ExecutionExerciseStopped');
  }finally{await journal.close();await lock.close();}
  // Lock and journal intentionally retained even after success: one-shot exercise.
}
