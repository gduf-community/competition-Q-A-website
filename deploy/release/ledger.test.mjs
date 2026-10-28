import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, symlink, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { recordVerifiedEvent, inspectRecovery, recordedRuns } from './ledger.mjs';
const policy = { adminActorIds: ['1','2'], target: 'synthetic-target' };
const initial = { operation: 'initiate', actorId: '1', requestId: 'a'.repeat(32), releaseDigest: 'b'.repeat(64),
  target: policy.target, expiresAt: 500, runId: '10', runAttempt: 1, nonce: 'c'.repeat(32), envelopeSha256: 'd'.repeat(64) };
const peer = { ...initial, operation: 'approve', actorId: '2', runId: '11', nonce: 'e'.repeat(32) };
async function fixture(fn) { const dir = await mkdtemp(path.join(tmpdir(), 'release-ledger-')); try { await fn(dir); } finally { await rm(dir, {recursive:true,force:true}); } }
test('durable two-person approval, no production authorization', () => fixture(async dir => {
  assert.equal((await recordVerifiedEvent(dir, initial, policy, 100)).status, 'awaiting-peer');
  assert.equal((await recordVerifiedEvent(dir, peer, policy, 101)).status, 'approved');
  const saved = JSON.parse(await readFile(path.join(dir, 'ledger.json')));
  assert.equal(saved.receipts.length, 2); assert.equal(saved.state.productionExecutionAllowed, false);
  await assert.rejects(recordVerifiedEvent(dir, peer, policy, 102), /Stopped/);
}));
test('concurrent writers cannot both acquire lock or create active requests', () => fixture(async dir => {
  const results = await Promise.allSettled([recordVerifiedEvent(dir, initial, policy, 100),
    recordVerifiedEvent(dir, {...initial,runId:'12',requestId:'f'.repeat(32),nonce:'1'.repeat(32)},policy,100)]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(JSON.parse(await readFile(path.join(dir,'ledger.json'))).runs.length,1);
}));
for (const [phase, expected] of [['prepared','prepare-not-committed'],['written','prepare-not-committed'],['committed','commit-present']]) {
  test(`crash ${phase} retains lock and supports read-only recovery classification`, () => fixture(async dir => {
    await assert.rejects(recordVerifiedEvent(dir, initial, policy, 100, stage=>{if(stage===phase)throw new Error('crash');}), /Stopped/);
    assert.equal((await inspectRecovery(dir)).state,expected);
    await assert.rejects(recordedRuns(dir), /ReleaseRecoveryRequired/);
    const { receiveQueue } = await import('./receive-queue.mjs');
    await assert.rejects(receiveQueue({client:{list:async()=>({objects:[]})},policy,jwks:{},ledgerRoot:dir,now:()=>101}), /ReleaseRecoveryRequired/);
    const pending = await readFile(path.join(dir,'pending.json'));
    await assert.rejects(recordVerifiedEvent(dir, initial, policy, 101), /Stopped/);
    assert.deepEqual(await readFile(path.join(dir,'pending.json')), pending);
  }));
}
test('global nonce/run replay rejected after request revoked', () => fixture(async dir => {
  await recordVerifiedEvent(dir, initial, policy, 100);
  await recordVerifiedEvent(dir, {...peer,operation:'revoke'},policy,101);
  await assert.rejects(recordVerifiedEvent(dir, {...initial,requestId:'f'.repeat(32),runId:'20'},policy,102), /Stopped/);
}));
test('symlink and corrupted ledger fail closed without touching target', () => fixture(async dir => {
  const target=path.join(dir,'synthetic'); await writeFile(target,'keep',{mode:0o600});
  await symlink(target,path.join(dir,'ledger.json'));
  await assert.rejects(recordVerifiedEvent(dir,initial,policy,100),/Stopped/);
  assert.equal(await readFile(target,'utf8'),'keep');
  assert.equal((await inspectRecovery(dir)).state,'unknown');
}));
test('non-private directory refused', () => fixture(async dir => {
  await chmod(dir,0o755); await assert.rejects(recordVerifiedEvent(dir,initial,policy,100));
}));
