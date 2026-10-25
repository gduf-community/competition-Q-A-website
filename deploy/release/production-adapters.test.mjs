import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { migrations } from './release-plan.mjs';
import { runAdapterSequence, fixedHelperAdapter, collectHelperResult, STEPS } from './production-adapters.mjs';
const request = { requestId: 'a'.repeat(32), releaseDigest: 'b'.repeat(64), target: 'i-synthetic', migrations: [] };
const approval = { ...request, status: 'approved', initiator: '204656371', approver: '243102818', expiresAt: 1000, rollbackBefore: 800, codeRollbackApproved: true };
function proof(operation) {
  return { ...request, version: 1, operation, ok: true, exitCode: 0, outcome: 'complete', stageVerified: true, schemaCompatible: true,
    rollbackCompatible: true, capacityVerified: true, helperInventoryVerified: true, receiptSha256: 'c'.repeat(64), noSecretsInReceipt: true,
    exclusiveCopy: true, maintenanceVerified: true, writersStopped: true, activeUploads: 0, dumpSha256: 'd'.repeat(64), pg18: true,
    tocVerified: true, restoreRehearsalVerified: true, baselineVerified: true, transactionCommitted: true, ledgerMode: 'explicit-receipt',
    applied: [], schemaVerified: true, pairVerified: true, effectiveConfigurationVerified: true, maintenanceRetained: true, oldPairRetained: true,
    realApplication: true, httpHealthy: true, seconds: 300, highDelta: 0, maxDelta: 0, oomDelta: 0, swapDelta: 0, restarts: 0,
    psiFullDeltaUs: 0, minAvailableMiB: 700, nginxTestPassed: true, publicHealthy: true, onlyCompetitionVhost: true,
    oldPairVerified: true, databaseUntouched: true, objectsUntouched: true };
}
async function fixture(change = {}) {
  const calls = [], records = [];
  const result = await runAdapterSequence({ request, approval, now: () => 100,
    invoke: async op => { calls.push(op); return proof(op); }, journal: async row => records.push(row), ...change });
  return { result, calls, records };
}
test('ordered adapters freeze writers before final DB backup, acceptance before reopening', async () => {
  const { result, calls, records } = await fixture();
  assert.equal(result.completed, true); assert.deepEqual(calls, STEPS);
  assert.ok(calls.indexOf('drain') < calls.indexOf('frozenBackup'));
  assert.equal(records.at(-1).state, 'complete');
});
for (const failed of STEPS) for (const kind of ['throw', 'nonzero', 'partial']) test(`${failed}: ${kind} never retries or restores data`, async () => {
  const calls = [], records = [];
  const { result } = await fixture({ journal: async r => records.push(r), invoke: async op => {
    calls.push(op); if (op !== failed) return proof(op);
    if (kind === 'throw') throw new Error('synthetic-private-detail');
    return { ...proof(op), ...(kind === 'nonzero' ? { exitCode: 1 } : { outcome: 'partial' }) };
  } });
  assert.equal(result.completed, false); assert.equal(result.rolledBack, false); assert.equal(calls.at(-1), failed);
  assert.ok(!records.some(r => r.state === 'complete')); assert.ok(!JSON.stringify(records).includes('synthetic-private-detail'));
});
test('known negative acceptance permits only explicitly approved code rollback, keeps maintenance', async () => {
  const calls = [];
  const { result } = await fixture({ invoke: async op => { calls.push(op); return op === 'accept' ? { ...proof(op), ok: false, observationComplete: true } : proof(op); } });
  assert.equal(result.rolledBack, true); assert.equal(result.maintenanceRetained, true); assert.equal(calls.at(-1), 'rollbackCode');
  assert.ok(!calls.includes('openIngress'));
});
for (const variant of ['cutoff', 'expired', 'stop', 'not-approved']) test(`negative acceptance ${variant}: no compensating mutation`, async () => {
  const calls = []; let time = 100, stopped = false;
  const { result } = await fixture({ now: () => time, stopRequested: () => stopped,
    approval: { ...approval, codeRollbackApproved: variant !== 'not-approved' }, invoke: async op => {
      calls.push(op); if (op === 'accept') { if (variant === 'cutoff') time = 800; if (variant === 'expired') time = 1000; if (variant === 'stop') stopped = true;
        return { ...proof(op), ok: false, observationComplete: true }; } return proof(op);
    } });
  assert.equal(result.rolledBack, false); assert.equal(calls.at(-1), 'accept');
});
test('rollback failure is uncertain, never opens ingress', async () => {
  const calls = [];
  const { result, records } = await fixture({ invoke: async op => {
    calls.push(op); if (op === 'rollbackCode') throw new Error('synthetic');
    return op === 'accept' ? { ...proof(op), ok: false, observationComplete: true } : proof(op);
  } });
  assert.equal(result.completed, false); assert.equal(result.rolledBack, false);
  assert.equal(records.at(-1).state, 'uncertain'); assert.equal(calls.at(-1), 'rollbackCode');
});
for (const crossing of ['cutoff', 'expiry', 'stop']) test(`rollback in progress crosses ${crossing}: no verified success`, async () => {
  let time = 100, stopped = false;
  const { result, records } = await fixture({ now: () => time, stopRequested: () => stopped, invoke: async op => {
    if (op === 'rollbackCode') { if (crossing === 'cutoff') time = 800; if (crossing === 'expiry') time = 1000; if (crossing === 'stop') stopped = true; }
    return op === 'accept' ? { ...proof(op), ok: false, observationComplete: true } : proof(op);
  } });
  assert.equal(result.rolledBack, false); assert.equal(records.at(-1).state, 'uncertain');
  assert.ok(!records.some(r => r.operation === 'rollbackCode' && r.state === 'verified'));
});
test('expiry before first mutation and during verified operation stops following steps', async () => {
  let calls = 0;
  await fixture({ now: () => 1000, invoke: async () => { calls++; } }); assert.equal(calls, 0);
  let time = 100;
  const { result } = await fixture({ now: () => time, invoke: async op => { calls++; time = 1000; return proof(op); } });
  assert.equal(result.completed, false); assert.equal(calls, 1);
});
test('journal failure never invokes next step or compensation', async () => {
  const calls = [];
  await assert.rejects(fixture({ invoke: async op => { calls.push(op); return proof(op); }, journal: async row => {
    if (row.operation === 'switchPair' && row.state === 'verified') throw new Error('disk full');
  } }), /JournalUnavailableReadOnlyReviewRequired/);
  assert.equal(calls.at(-1), 'switchPair');
});
test('unknown SQL and self approval reject before all calls', async () => {
  await assert.rejects(fixture({ request: { ...request, migrations: [{ name: 'arbitrary.sql', sha256: 'a'.repeat(64) }] } }), /RequestRejected/);
  await assert.rejects(fixture({ approval: { ...approval, approver: approval.initiator } }), /ApprovalRejected/);
  await assert.rejects(fixture({ request: { ...request, migrations: migrations.map(([name, sha256]) => ({ name, sha256, sql: 'unexpected SQL' })) } }), /RequestRejected/);
});
test('real process adapter defaults to refused before touching fixed helper', async () => {
  const invoke = fixedHelperAdapter({ helperSha256: 'a'.repeat(64), target: request.target, authorization: {}, now: () => 100 });
  await assert.rejects(invoke('preflight', request), /ProductionNotAuthorized|HelperConfigurationRejected/);
  await assert.rejects(invoke('arbitrary-command', request), /HelperConfigurationRejected/);
});
test('no receiver or production entrypoint wired to offline adapter', async () => {
  for (const file of ['receiver.mjs', 'execution-contract.mjs']) assert.doesNotMatch(await readFile(new URL(file, import.meta.url), 'utf8'), /production-adapters/);
});
for (const [name, source, seconds] of [
  ['timeout', 'setInterval(()=>{},1000)', 0.1],
  ['stdout limit', "process.stdout.write('x'.repeat(17000));setInterval(()=>{},1000)", 2],
  ['stderr limit', "process.stderr.write('private'.repeat(10000));setInterval(()=>{},1000)", 2],
  ['nonzero', "process.stdout.write('{}');process.exit(1)", 2],
  ['invalid JSON', "process.stdout.write('synthetic-private');", 2],
]) test(`real isolated synthetic process: ${name} rejects safely and exits`, async () => {
  const child = spawn(process.execPath, ['-e', source], { env: {}, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  await assert.rejects(collectHelperResult(child, { payload: '{}', deadline: Date.now() / 1000 + seconds, now: () => Date.now() / 1000 }), { message: 'HelperOutcomeUncertain' });
  assert.ok(child.exitCode !== null || child.signalCode !== null);
});
test('real isolated synthetic process returns only bounded JSON', async () => {
  const child = spawn(process.execPath, ['-e', "process.stdin.resume();process.stdin.on('end',()=>process.stdout.write('{\"ok\":true}'))"], { env: {}, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  assert.deepEqual(await collectHelperResult(child, { payload: '{}', deadline: Date.now() / 1000 + 2, now: () => Date.now() / 1000 }), { ok: true });
});
test('caller cancellation terminates only its synthetic process group, outcome uncertain', async () => {
  const controller = new AbortController();
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { env: {}, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const timer = setTimeout(() => controller.abort(), 50);
  try {
    await assert.rejects(collectHelperResult(child, { payload: '{}', deadline: Date.now() / 1000 + 2, now: () => Date.now() / 1000, signal: controller.signal }), /HelperOutcomeUncertain/);
    assert.equal(child.signalCode, 'SIGKILL');
  } finally { clearTimeout(timer); }
});
