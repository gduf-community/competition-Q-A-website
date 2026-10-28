import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  TARGET, MIGRATIONS, OPERATIONS, FORMAL_SHA, REHEARSAL_SOURCE, REHEARSAL_TARGET, DEFAULT_BINDING,
  validateBinding, loadBinding,
  validateRequest, proofBase, digestReceipt, samplePsiTotal, clampPsiDelta,
  validateRehearsalEvidence,
  translatePreflight, translateConfigBackup, translateDrain, translateFrozenBackup,
  translateMigrate, translateSwitchPair, translateAccept, translateOpenIngress, translateRollbackCode,
} from './production-helper.mjs';

const goodReq = {
  version: 1, operation: 'preflight', requestId: 'a'.repeat(32), releaseDigest: 'b'.repeat(64),
  target: TARGET, migrations: MIGRATIONS.map(m => ({ ...m })),
};

test('validateRequest accepts the fixed pair and rejects anything else', () => {
  assert.deepEqual(validateRequest(goodReq), {
    requestId: goodReq.requestId, releaseDigest: goodReq.releaseDigest, target: TARGET, migrations: goodReq.migrations,
  });
  assert.throws(() => validateRequest({ ...goodReq, target: 'i-other' }), e => e.safeCode === 'TargetRejected');
  assert.throws(() => validateRequest({ ...goodReq, releaseDigest: 'x'.repeat(63) }), e => e.safeCode === 'RequestRejected');
  assert.throws(() => validateRequest({ ...goodReq, requestId: 'a'.repeat(32).toUpperCase() }), e => e.safeCode === 'RequestRejected');
  assert.throws(() => validateRequest({ ...goodReq, migrations: [{ name: '0033_official_awards.sql', sha256: 'f'.repeat(64) }] }), e => e.safeCode === 'MigrationListRejected');
  assert.throws(() => validateRequest({ ...goodReq, migrations: goodReq.migrations.map(m => ({ ...m, extra: 1 })) }), e => e.safeCode === 'RequestRejected');
});

test('validateRequest is binding-driven, not hardcoded to the first update', () => {
  const other = {
    ...DEFAULT_BINDING,
    target: 'i-other-instance',
    migrations: [{ name: '0040_something.sql', sha256: 'e'.repeat(64) }],
  };
  const req = { version: 1, operation: 'preflight', requestId: 'c'.repeat(32), releaseDigest: 'd'.repeat(64), target: 'i-other-instance', migrations: [{ name: '0040_something.sql', sha256: 'e'.repeat(64) }] };
  assert.equal(validateRequest(req, other).target, 'i-other-instance');
  // The same request is rejected against the default (first-update) binding.
  assert.throws(() => validateRequest(req), e => e.safeCode === 'TargetRejected');
});

test('validateBinding accepts the audited default and rejects malformed bindings', () => {
  assert.equal(validateBinding(DEFAULT_BINDING).target, TARGET);
  assert.throws(() => validateBinding({ ...DEFAULT_BINDING, version: 2 }), e => e.safeCode === 'BindingRejected');
  assert.throws(() => validateBinding({ ...DEFAULT_BINDING, target: 'not-an-instance-id' }), e => e.safeCode === 'BindingRejected');
  assert.throws(() => validateBinding({ ...DEFAULT_BINDING, formalSha: 'short' }), e => e.safeCode === 'BindingRejected');
  assert.throws(() => validateBinding({ ...DEFAULT_BINDING, migrations: [] }), e => e.safeCode === 'BindingRejected');
  assert.throws(() => validateBinding({ ...DEFAULT_BINDING, executors: { ...DEFAULT_BINDING.executors, incremental: { ...DEFAULT_BINDING.executors.incremental, sha256: 'z'.repeat(64) } } }), e => e.safeCode === 'BindingRejected');
});

test('loadBinding falls back to the default binding when no file is present', () => {
  assert.equal(loadBinding('/nonexistent/release-binding.json').target, TARGET);
  assert.deepEqual(loadBinding('/nonexistent/release-binding.json').migrations, MIGRATIONS);
});

test('proofBase carries identity + fixed outcome fields for every operation', () => {
  for (const op of OPERATIONS) {
    const p = proofBase(goodReq, op);
    assert.equal(p.version, 1);
    assert.equal(p.operation, op);
    assert.equal(p.requestId, goodReq.requestId);
    assert.equal(p.releaseDigest, goodReq.releaseDigest);
    assert.equal(p.target, TARGET);
    assert.equal(p.exitCode, 0);
    assert.equal(p.ok, true);
    assert.equal(p.outcome, 'complete');
  }
});

test('digestReceipt is deterministic and order-independent', () => {
  const a = digestReceipt([['b', '1'], ['a', '2']]);
  const b = digestReceipt([['a', '2'], ['b', '1']]);
  assert.equal(a, b);
  assert.match(a, /^[a-f0-9]{64}$/);
  assert.notEqual(a, digestReceipt([['a', '2'], ['b', '3']]));
});

test('samplePsiTotal sums full-total microseconds across cpu/memory/io', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'psi-'));
  try {
    writeFileSync(path.join(dir, 'cpu'), 'some avg10=0.00 avg60=0.00 avg300=0.00 total=1000\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=111\n');
    writeFileSync(path.join(dir, 'memory'), 'some avg10=0.00 avg60=0.00 avg300=0.00 total=2000\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=222\n');
    writeFileSync(path.join(dir, 'io'), 'some avg10=0.00 avg60=0.00 avg300=0.00 total=3000\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=333\n');
    assert.equal(samplePsiTotal(dir), 111 + 222 + 333);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('samplePsiTotal returns null when any full total is absent', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'psi-'));
  try {
    writeFileSync(path.join(dir, 'cpu'), 'full avg10=0.00 total=1\n');
    // memory missing -> null
    writeFileSync(path.join(dir, 'io'), 'full avg10=0.00 total=1\n');
    assert.equal(samplePsiTotal(dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('clampPsiDelta bounds to [0, 1000000] microseconds', () => {
  assert.equal(clampPsiDelta(0), 0);
  assert.equal(clampPsiDelta(999999), 999999);
  assert.equal(clampPsiDelta(2e9), 1000000);
  assert.throws(() => clampPsiDelta(-1), e => e.safeCode === 'PsiSampleRejected');
});

test('translatePreflight requires incremental unmodified + switch noActivation', () => {
  const p = translatePreflight(JSON.stringify({ status: 'complete', productionUnmodified: true }), { passed: true, noActivation: true });
  assert.deepEqual(p, { stageVerified: true, schemaCompatible: true, rollbackCompatible: true, capacityVerified: true, helperInventoryVerified: true });
  assert.throws(() => translatePreflight(JSON.stringify({ status: 'complete', productionUnmodified: false }), { passed: true, noActivation: true }), e => e.safeCode === 'PreflightIncrementalRejected');
});

test('translateConfigBackup emits a 64-hex receipt and refuses empty backup', () => {
  const p = translateConfigBackup({ formalSha256: FORMAL_SHA }, new Map([['competition-api.service', 'h1'], ['formal-nginx.conf', 'h2']]));
  assert.match(p.receiptSha256, /^[a-f0-9]{64}$/);
  assert.equal(p.noSecretsInReceipt, true);
  assert.equal(p.exclusiveCopy, true);
  assert.throws(() => translateConfigBackup(null, new Map()), e => e.safeCode === 'ConfigSnapshotRejected');
  assert.throws(() => translateConfigBackup({}, new Map()), e => e.safeCode === 'ConfigBackupEmpty');
});

test('translateDrain maps drain evidence to zero active uploads', () => {
  const p = translateDrain({ passed: true }, { passed: true, drain: { establishedAppSockets: 0 } });
  assert.deepEqual(p, { maintenanceVerified: true, writersStopped: true, activeUploads: 0 });
  assert.throws(() => translateDrain({ passed: true }, { passed: true, drain: { establishedAppSockets: 3 } }), e => e.safeCode === 'DrainNotIdle');
});

test('translateFrozenBackup requires stopped writers + restore rehearsal', () => {
  const inc = JSON.stringify({ status: 'complete', backupSha256: 'c'.repeat(64) });
  const complete = { applicationServicesKeptStopped: true, hashes: { 'fresh-production.dump': 'c'.repeat(64) } };
  const p = translateFrozenBackup(inc, complete, JSON.stringify({ status: 'complete' }));
  assert.deepEqual(p, { writersStopped: true, dumpSha256: 'c'.repeat(64), pg18: true, tocVerified: true, restoreRehearsalVerified: true, baselineVerified: true });
  assert.throws(() => translateFrozenBackup(inc, { ...complete, applicationServicesKeptStopped: false }, JSON.stringify({ status: 'complete' })), e => e.safeCode === 'WritersNotStopped');
  assert.throws(() => translateFrozenBackup(JSON.stringify({ status: 'complete', backupSha256: 'c'.repeat(64) }), { ...complete, hashes: { 'fresh-production.dump': 'd'.repeat(64) } }, JSON.stringify({ status: 'complete' })), e => e.safeCode === 'BackupHashMismatch');
});

test('validateRehearsalEvidence accepts only the pinned script + fixed rehearsal pair', () => {
  const snapshotSha = '379e1dd23a44071c17db7d7c0eced79661ff4c08bd425b635cce2f790a89f21c';
  const manifest = { source: REHEARSAL_SOURCE, target: REHEARSAL_TARGET, scriptSha256: snapshotSha };
  assert.equal(validateRehearsalEvidence({ phase: 'restore', status: 'complete' }, manifest, snapshotSha), true);
  assert.throws(() => validateRehearsalEvidence({ phase: 'restore', status: 'incomplete' }, manifest, snapshotSha), e => e.safeCode === 'RehearsalEvidenceRejected');
  assert.throws(() => validateRehearsalEvidence({ phase: 'restore', status: 'complete' }, { ...manifest, source: 'competition_other' }, snapshotSha), e => e.safeCode === 'RehearsalIdentityRejected');
  assert.throws(() => validateRehearsalEvidence({ phase: 'restore', status: 'complete' }, { ...manifest, scriptSha256: 'f'.repeat(64) }, snapshotSha), e => e.safeCode === 'RehearsalScriptRejected');
});

test('translateMigrate echoes request migrations and enforces explicit-receipt ledger', () => {
  const mig = JSON.stringify({ status: 'complete', commitstate: 'committed', ledgerUnchanged: true });
  const complete = { passed: true, committed: true, ledgerUnchanged: true, sqlHashes: Object.fromEntries(MIGRATIONS.map(m => [m.name, m.sha256])) };
  const p = translateMigrate(mig, complete, goodReq.migrations);
  assert.equal(p.transactionCommitted, true);
  assert.equal(p.ledgerMode, 'explicit-receipt');
  assert.equal(JSON.stringify(p.applied), JSON.stringify(goodReq.migrations));
  assert.equal(p.schemaVerified, true);
  assert.throws(() => translateMigrate(JSON.stringify({ status: 'complete', commitstate: 'committed', ledgerUnchanged: false }), complete, goodReq.migrations), e => e.safeCode === 'LedgerTouched');
});

test('translateSwitchPair / translateOpenIngress / translateRollbackCode', () => {
  assert.deepEqual(translateSwitchPair({ passed: true, publicSwitched: false }), { pairVerified: true, effectiveConfigurationVerified: true, maintenanceRetained: true, oldPairRetained: true });
  assert.deepEqual(translateOpenIngress({ passed: true }), { nginxTestPassed: true, publicHealthy: true, onlyCompetitionVhost: true });
  assert.deepEqual(translateRollbackCode({ passed: true, databaseRollback: false, maintenanceRetained: true }), { oldPairVerified: true, schemaCompatible: true, databaseUntouched: true, objectsUntouched: true, maintenanceRetained: true });
  assert.throws(() => translateRollbackCode({ passed: true, databaseRollback: true, maintenanceRetained: true }), e => e.safeCode === 'RollbackRejected');
});

test('translateAccept derives PSI delta and 300s minimum', () => {
  const vr = { passed: true, loopbackQaPassed: true, resourceChecksPassed: true, observedSeconds: 300, newMemoryEvents: false, hostMinimumAvailableBytes: 512 * 1024 * 1024 };
  const p = translateAccept(vr, 1000, 2001);
  assert.equal(p.realApplication, true);
  assert.equal(p.httpHealthy, true);
  assert.equal(p.seconds, 300);
  assert.equal(p.highDelta, 0); assert.equal(p.maxDelta, 0); assert.equal(p.oomDelta, 0); assert.equal(p.swapDelta, 0); assert.equal(p.restarts, 0);
  assert.equal(p.psiFullDeltaUs, 1001);
  assert.equal(p.minAvailableMiB, 512);
  assert.throws(() => translateAccept({ ...vr, observedSeconds: 299 }, 0, 0), e => e.safeCode === 'AcceptanceTooShort');
  assert.throws(() => translateAccept(vr, null, 0), e => e.safeCode === 'PsiUnavailable');
  assert.throws(() => translateAccept({ ...vr, newMemoryEvents: true }, 0, 0), e => e.safeCode === 'MemoryEventObserved');
});
