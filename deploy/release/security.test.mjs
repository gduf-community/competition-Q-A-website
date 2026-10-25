import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { checkAdmin, REPOSITORY, WEB_REPOSITORY } from './admin-gate.mjs';
const { privateKey: appPrivateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const appPrivateKeyPem = appPrivateKey.export({ type: 'pkcs8', format: 'pem' });
const installationUrl = 'https://api.github.com/app/installations/12345678/access_tokens';
function withInstallation(respond) {
  return async (url, options) => {
    if (url === installationUrl) {
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'error');
      return new Response(JSON.stringify({ token: 'synthetic-installation-token' }), { status: 201 });
    }
    return respond(url, options);
  };
}
import { verifyRequest, verifyApproval } from './verify-request.mjs';
import { recordVerifiedEvent } from './ledger.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { receiveQueue } from './receive-queue.mjs';
const context = { GITHUB_REPOSITORY: REPOSITORY, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
  GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '456', GITHUB_ACTOR: 'synthetic-admin', GITHUB_TRIGGERING_ACTOR: 'synthetic-admin', GITHUB_ACTOR_ID: '204656371',
  RELEASE_ADMIN_APP_ID: '5464547', RELEASE_ADMIN_APP_PRIVATE_KEY: appPrivateKeyPem, RELEASE_ADMIN_INSTALLATION_ID: '12345678' };
const admin = { permission: 'admin', role_name: 'admin', user: { id: 204656371, login: 'synthetic-admin' } };
test('actual permission endpoint shape accepts admin; token sent only to fixed API', async () => {
  const result = await checkAdmin(context, withInstallation(async (url, options) => {
    assert.ok([REPOSITORY,WEB_REPOSITORY].some(r=>url===`https://api.github.com/repos/${r}/collaborators/synthetic-admin/permission`));
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-installation-token');
    return new Response(JSON.stringify(admin));
  }));
  assert.equal(result.adminVerified, true);
});
for (const permission of ['write', 'maintain', 'read', 'none', undefined]) test(`reject role ${permission}`, async () => {
  await assert.rejects(checkAdmin(context, withInstallation(async () => new Response(JSON.stringify({ ...admin, permission })))), /Rejected/);
});
for (const status of [401, 403, 404, 429, 500]) test(`admin lookup ${status} fails closed`, async () => {
  await assert.rejects(checkAdmin(context, withInstallation(async () => new Response('synthetic-secret', { status }))), /Rejected/);
});
for (const override of [{ GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_TRIGGERING_ACTOR: 'other-admin' },
  { GITHUB_EVENT_NAME: 'push' }, { GITHUB_REF: 'refs/heads/feature' }, { GITHUB_REPOSITORY: 'other/repo' }]) {
  test(`reject context ${JSON.stringify(override)}`, async () => {
    await assert.rejects(checkAdmin({ ...context, ...override }, () => { throw new Error('MustNotFetch'); }), /ContextRejected/);
  });
}
test('admin user id must match signed run identity', async () => {
  await assert.rejects(checkAdmin(context, withInstallation(async () => new Response(JSON.stringify({ ...admin, user: { ...admin.user, id: 999 } })))), /Rejected/);
});

// Ephemeral synthetic test key only: never written to disk or used with production.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture', use: 'sig', alg: 'RS256' }] };
const policy = { repositoryId: '11', ownerId: '22', subject: 'synthetic-exact-subject',
  jobWorkflowRef: `${REPOSITORY}/.github/workflows/release-publish.yml@${'a'.repeat(40)}`,
  controllerSha: 'a'.repeat(40), adminActorIds: ['204656371', '243102818'] };
const now = 100000;
const manifestBytes = Buffer.from(JSON.stringify({ version: 1, actorId: '204656371', runId: '456',
  releaseId: 'c'.repeat(32), expiresAt: now + 60, plan: { purpose: 'competition-release-plan-only', executionEnabled: false } }));
const claims = { iss: 'https://token.actions.githubusercontent.com',
  aud: 'urn:competition-release:sha256:' + createHash('sha256').update(manifestBytes).digest('hex'),
  repository: REPOSITORY, repository_id: '11', repository_owner_id: '22', repository_visibility: 'private',
  ref: 'refs/heads/main', event_name: 'workflow_dispatch', run_attempt: '1', sub: policy.subject,
  job_workflow_ref: policy.jobWorkflowRef, job_workflow_sha: policy.controllerSha, workflow_sha: policy.controllerSha,
  exp: now + 300, iat: now, nbf: now, actor_id: '204656371', run_id: '456' };
function token(c = claims, header = { alg: 'RS256', typ: 'JWT', kid: 'fixture' }) {
  const data = [header, c].map(x => Buffer.from(JSON.stringify(x)).toString('base64url')).join('.');
  return data + '.' + sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url');
}
test('signed digest-bound request verifies but never authorizes production', () => {
  assert.equal(verifyRequest({ token: token(), manifestBytes, jwks, policy, now }).productionExecutionAllowed, false);
});
for (const override of [{ aud: 'sts.aliyuncs.com' }, { repository_id: '999' }, { actor_id: '999' },
  { job_workflow_sha: 'b'.repeat(40) }, { run_attempt: '2' }, { exp: now }, { iat: now + 1 },
  { nbf: now + 1 }, { sub: 'other' }, { ref: 'refs/heads/other' }, { repository_visibility: 'public' }]) {
  test(`reject JWT claims ${JSON.stringify(override)}`, () => {
    assert.throws(() => verifyRequest({ token: token({ ...claims, ...override }), manifestBytes, jwks, policy, now }), /Rejected/);
  });
}
test('tampered manifest rejected', () => {
  assert.throws(() => verifyRequest({ token: token(), manifestBytes: Buffer.concat([manifestBytes, Buffer.from(' ')]), jwks, policy, now }), /Rejected/);
});
test('token-controlled key URL rejected', () => {
  assert.throws(() => verifyRequest({ token: token(claims, { alg: 'RS256', typ: 'JWT', kid: 'fixture', jku: 'https://invalid.example/' }), manifestBytes, jwks, policy, now }), /Rejected/);
});
test('wrong issuer signing key rejected', () => {
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'jwk' });
  assert.throws(() => verifyRequest({ token: token(), manifestBytes, jwks: { keys: [{ ...other, kid: 'fixture', use: 'sig', alg: 'RS256' }] }, policy, now }), /Rejected/);
});
const approvalPolicy = {...policy,target:'synthetic-target'};
const event = {version:2,operation:'initiate',requestId:'e'.repeat(32),releaseDigest:'f'.repeat(64),
  actorId:'204656371',runId:'456',nonce:'1'.repeat(32),target:approvalPolicy.target,
  expiresAt:now+120,requestExpiresAt:now+900};
function verifyEvent(m, changedClaims={}) {
  const bytes=Buffer.from(JSON.stringify(m));
  const c={...claims,aud:'urn:competition-release:sha256:'+createHash('sha256').update(bytes).digest('hex'),...changedClaims};
  return verifyApproval({token:token(c),manifestBytes:bytes,jwks,policy:approvalPolicy,now});
}
test('v2 signed peer event passes from signature verification into durable two-person ledger',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'signed-approval-test-'));
  try{
    const first=verifyEvent(event);
    assert.equal((await recordVerifiedEvent(dir,first,approvalPolicy,now)).status,'awaiting-peer');
    const second=verifyEvent({...event,operation:'approve',actorId:'243102818',runId:'457',nonce:'2'.repeat(32)},
      {actor_id:'243102818',run_id:'457'});
    assert.equal((await recordVerifiedEvent(dir,second,approvalPolicy,now)).status,'approved');
    await assert.rejects(recordVerifiedEvent(dir,second,approvalPolicy,now),/Stopped/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
for(const override of [{target:'other'}, {operation:'execute'}, {nonce:'invalid'}, {expiresAt:now},
  {expiresAt:now+301},{requestExpiresAt:now},{requestExpiresAt:now+901},{runId:'999'},
  {actorId:'243102818'},{extra:'not-allowed'},{releaseDigest:'invalid'}]) {
  test('v2 rejects '+JSON.stringify(override),()=>assert.throws(()=>verifyEvent({...event,...override}),/Rejected/));
}
test('bounded OSS queue verifies signatures, peer approvals and replay receipts without production execution',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'signed-queue-test-'));
  try{
    const planBytes=Buffer.from('{"synthetic":"plan"}');
    const planDigest=createHash('sha256').update(planBytes).digest('hex');
    const prefix='_competition-releases/v1/'+event.requestId+'/';
    const files=new Map([[prefix+'plan.json',planBytes]]);
    for(const [actorId,runId,operation,nonce] of [['204656371','456','initiate','1'],['243102818','457','approve','2']]){
      const bytes=Buffer.from(JSON.stringify({...event,actorId,runId,operation,nonce:nonce.repeat(32),releaseDigest:planDigest}));
      const jwt=token({...claims,actor_id:actorId,run_id:runId,aud:'urn:competition-release:sha256:'+createHash('sha256').update(bytes).digest('hex')});
      files.set(prefix+'events/'+runId+'.json',bytes);files.set(prefix+'events/'+runId+'.jwt',Buffer.from(jwt));
    }
    const client={list:async()=>({objects:[...files.keys()].map(name=>({name,lastModified:new Date(now*1000).toISOString()})),isTruncated:false}),
      getStream:async key=>({stream:Readable.from(files.get(key))})};
    const result=await receiveQueue({client,policy:approvalPolicy,jwks,ledgerRoot:dir,now:()=>now});
    assert.equal(result.accepted,2);assert.equal(result.productionExecutionAllowed,false);
    const replay=await receiveQueue({client,policy:approvalPolicy,jwks,ledgerRoot:dir,now:()=>now});
    assert.equal(replay.accepted,0);assert.equal(replay.skipped,2);
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('caller SHA may differ from pinned reusable controller; wrong reusable controller is rejected',()=>{
  assert.equal(verifyEvent(event,{workflow_sha:'b'.repeat(40)}).operation,'initiate');
  assert.throws(()=>verifyEvent(event,{job_workflow_sha:'b'.repeat(40)}),/Rejected/);
});

test('Web permission inaccessible or downgraded rejects even API admin', async()=> {
  for (const mode of ['403','write']) await assert.rejects(checkAdmin(context, withInstallation(async url => {
    if(url.includes(WEB_REPOSITORY)) return mode==='403'?new Response('',{status:403}):new Response(JSON.stringify({...admin,permission:'write'}));
    return new Response(JSON.stringify(admin));
  })), /AdminCheckRejected/);
});
test('source signature is verified before peer ledger; persisted provenance survives JWT expiry',async()=>{
 const {mkdir}=await import('node:fs/promises');
 const {readSourceReceipt}=await import('./source-receipt.mjs');
 const dir=await mkdtemp(path.join(tmpdir(),'source-queue-test-'));
 try{
 await mkdir(path.join(dir,'sources'),{mode:0o700});
 const pinned={...approvalPolicy,buildSourcePolicy:policy};
 const sourcePlan={purpose:'competition-release-plan-only',executionEnabled:false,units:[]};
 const planRaw=Buffer.from(JSON.stringify(sourcePlan,null,2)+'\n');const digest=createHash('sha256').update(planRaw).digest('hex');
 const sourceRaw=Buffer.from(JSON.stringify({version:1,actorId:'204656371',runId:'450',releaseId:event.requestId,expiresAt:now+120,plan:sourcePlan}));
 const prefix='_competition-releases/v1/'+event.requestId+'/';
 const files=new Map([[prefix+'plan.json',planRaw],[prefix+'source.json',sourceRaw],[prefix+'source.jwt',Buffer.from(token({...claims,run_id:'450',aud:'urn:competition-release:sha256:'+createHash('sha256').update(sourceRaw).digest('hex')}))]]);
 const client={list:async()=>({objects:[...files.keys()].map(name=>({name,lastModified:new Date(now*1000).toISOString()})),isTruncated:false}),getStream:async key=>({stream:Readable.from(files.get(key))})};
 const first=await receiveQueue({client,policy:pinned,jwks,ledgerRoot:dir,now:()=>now});assert.equal(first.sourcesVerified,1);
 assert.equal((await readSourceReceipt(path.join(dir,'sources'),event.requestId)).releaseDigest,digest);
 for(const [actorId,runId,operation,nonce] of [['204656371','456','initiate','1'],['243102818','457','approve','2']]){
 const m=Buffer.from(JSON.stringify({...event,actorId,runId,operation,nonce:nonce.repeat(32),releaseDigest:digest,expiresAt:now+450}));
 const jwt=token({...claims,iat:now+330,nbf:now+330,exp:now+600,run_id:runId,actor_id:actorId,aud:'urn:competition-release:sha256:'+createHash('sha256').update(m).digest('hex')});
 files.set(prefix+'events/'+runId+'.json',m);files.set(prefix+'events/'+runId+'.jwt',Buffer.from(jwt));
 }
 const second=await receiveQueue({client,policy:pinned,jwks,ledgerRoot:dir,now:()=>now+340});assert.equal(second.accepted,2);assert.equal(second.sourcesVerified,0);
 }finally{await rm(dir,{recursive:true,force:true});}
});
