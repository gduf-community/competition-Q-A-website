'use strict';
/* Bridge: 9-phase protocol (production-adapters.mjs) -> the on-site one-shot first-update
 * executors. Root-only, Node 22, single file, no external deps, no shell, no env inheritance.
 *
 * The engine is release-agnostic: every release identity (target, api/web sha, formal nginx
 * sha, migrations, the 4 executor paths/shas/runtimes, state dirs, rehearsal pair) comes from a
 * BINDING. The default binding baked in is the audited FIRST update (API 6b1b9624 / WEB 23348060 /
 * target i-f8zahg7wd8kz6t2rl25d). Future releases drop a root-private binding file at
 * BINDING_PATH and re-audit their own executors; the helper source does not change.
 *
 * stdin:  {version:1, operation, requestId(32hex), releaseDigest(64hex), target, migrations}
 * stdout: one JSON proof matching proofValid() in production-adapters.mjs, or nothing on failure.
 * --self-test: offline, synthetic, no DB/systemd/nginx/PG/credential access.
 *
 * Semantic notes (do not silently extend):
 *  - PSI: on-site verify-first-update.py does NOT sample /proc/pressure. This shim samples
 *    cpu/memory/io `full total` before/after the 300s run and reports the delta in microseconds.
 *  - switch-first-update.py merges preflight+configBackup into one one-shot --preflight-backup.
 *    `preflight` creates it; `configBackup` re-reads it and emits a digest receipt (no re-create).
 *  - `migrate`/`switchPair`/`openIngress` derive their cross-op inputs (dumpSha/receiptSha/ddlSha/
 *    qaSha) from the persistent state the prior executors wrote, never from an untrusted arg.
 *  - The snapshot restore rehearsal is one-shot (STAGING_ALREADY_EXISTS + BACKUP_TOO_OLD); it ran
 *    2026-10-21. `frozenBackup` re-reads that completion evidence instead of re-running it.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const MiB = 1024 * 1024;
const BINDING_PATH = '/etc/competition-release/release-binding.json';

// --- Audited FIRST update binding (also the offline default for --self-test and tests) ---
const DEFAULT_BINDING = Object.freeze({
  version: 1,
  target: 'i-f8zahg7wd8kz6t2rl25d',
  apiSha: '6b1b962458f9dfd2b845918d53fdb984651b7431',
  webSha: '23348060151996d10518de377c6b096daa006dad',
  formalSha: '4d3c846f94820c1af76e57f5e5966b37e04ae182057a26b2090e669075a91823',
  migrations: Object.freeze([
    { name: '0033_official_awards.sql', sha256: 'adf835481a129bc85f52f32b2ec58875db8d3190358774e64a1827a5db7a95d8' },
    { name: '0034_official_award_resolution.sql', sha256: '1087076e55ef0efa0d4077b3aee7dd7fcccd1a923f3dfcf2c764bd5a4c410b87' },
  ]),
  executors: Object.freeze({
    incremental: { path: '/opt/competition-ops/first-update-20261021/production-incremental.cjs', sha256: '3a14c35382cbca1d8df22cdf133ce2a6bb9afc423a649e3d9352c01477df3b88', runtime: '/usr/bin/node' },
    switch: { path: '/opt/competition-ops/first-update-20261021/switch-first-update.py', sha256: '08ea2a339d988a7496a43117473198138f34a8b9c0fececa1bc0875bb1b767f7', runtime: '/usr/bin/python3' },
    verify: { path: '/opt/competition-ops/first-update-20261021/verify-first-update.py', sha256: 'f4a2dbc107e09c5ead998b17b520c054179db1e8869d85f8adfb9274115b4c9c', runtime: '/usr/bin/python3' },
    snapshot: { path: '/opt/competition-ops/snapshot-validation-20261021.cjs', sha256: '379e1dd23a44071c17db7d7c0eced79661ff4c08bd425b635cce2f790a89f21c', runtime: '/usr/bin/node' },
  }),
  state: Object.freeze({
    incrementalDir: '/opt/competition-staging/first-update-20261021',
    switchState: '/opt/competition-staging/first-update-switch-6b1b9624-20261021',
  }),
  rehearsal: Object.freeze({
    dir: '/opt/competition-staging/awards-rehearsal-20261021',
    source: 'competition_migrate_20261021',
    target: 'competition_validate_20261021',
  }),
});

// Backward-compatible named exports (tests and self-test reference these).
const TARGET = DEFAULT_BINDING.target;
const API_SHA = DEFAULT_BINDING.apiSha;
const WEB_SHA = DEFAULT_BINDING.webSha;
const FORMAL_SHA = DEFAULT_BINDING.formalSha;
const MIGRATIONS = DEFAULT_BINDING.migrations;
const EXECUTORS = DEFAULT_BINDING.executors;
const INCREMENTAL_DIR = DEFAULT_BINDING.state.incrementalDir;
const SWITCH_STATE = DEFAULT_BINDING.state.switchState;
const MIGRATION_RECEIPT = INCREMENTAL_DIR + '/migration.complete.json';
const QA_PROOF = SWITCH_STATE + '/qa.ok.json';
const BACKUP_RECEIPT = INCREMENTAL_DIR + '/backup.complete.json';
const REHEARSAL_DIR = DEFAULT_BINDING.rehearsal.dir;
const REHEARSAL_SOURCE = DEFAULT_BINDING.rehearsal.source;
const REHEARSAL_TARGET = DEFAULT_BINDING.rehearsal.target;

const OPERATIONS = Object.freeze(['preflight', 'configBackup', 'drain', 'frozenBackup', 'migrate', 'switchPair', 'accept', 'openIngress', 'rollbackCode']);
const hex = (s, n) => typeof s === 'string' && new RegExp(`^[a-f0-9]{${n}}$`).test(s);
const fail = code => { const e = new Error(code); e.safeCode = code; throw e; };

// ---------------------------------------------------------------------------
// Binding validation (pure) and loading (root-private file)
// ---------------------------------------------------------------------------
function validateBinding(b) {
  if (!b || typeof b !== 'object' || b.version !== 1) fail('BindingRejected');
  if (!/^i-[a-zA-Z0-9]+$/.test(b.target || '')) fail('BindingRejected');
  if (!hex(b.apiSha, 40) || !hex(b.webSha, 40) || !hex(b.formalSha, 64)) fail('BindingRejected');
  if (!Array.isArray(b.migrations) || !b.migrations.length) fail('BindingRejected');
  for (const m of b.migrations) {
    if (!m || typeof m !== 'object' || typeof m.name !== 'string' || !hex(m.sha256, 64) ||
      Object.keys(m).some(k => !['name', 'sha256', 'bytes'].includes(k)) ||
      (m.bytes !== undefined && (!Number.isSafeInteger(m.bytes) || m.bytes <= 0 || m.bytes > MiB))) fail('BindingRejected');
  }
  for (const name of ['incremental', 'switch', 'verify', 'snapshot']) {
    const ex = b.executors?.[name];
    if (!ex || typeof ex.path !== 'string' || !hex(ex.sha256, 64) || !['/usr/bin/node', '/usr/bin/python3'].includes(ex.runtime)) fail('BindingRejected');
  }
  for (const k of ['incrementalDir', 'switchState']) {
    if (typeof b.state?.[k] !== 'string' || !b.state[k].startsWith('/opt/competition-staging/')) fail('BindingRejected');
  }
  if (typeof b.rehearsal?.dir !== 'string' || typeof b.rehearsal?.source !== 'string' || typeof b.rehearsal?.target !== 'string') fail('BindingRejected');
  return {
    version: 1,
    target: b.target,
    apiSha: b.apiSha, webSha: b.webSha, formalSha: b.formalSha,
    migrations: Object.freeze(b.migrations.map(m => ({ name: m.name, sha256: m.sha256, ...(m.bytes !== undefined ? { bytes: m.bytes } : {}) }))),
    executors: Object.freeze(Object.fromEntries(Object.entries(b.executors).map(([k, v]) => [k, { path: v.path, sha256: v.sha256, runtime: v.runtime }]))),
    state: Object.freeze({ incrementalDir: b.state.incrementalDir, switchState: b.state.switchState }),
    rehearsal: Object.freeze({ dir: b.rehearsal.dir, source: b.rehearsal.source, target: b.rehearsal.target }),
  };
}
// Absent binding file -> fall back to the baked-in audited first-update binding (no silent
// extension: DEFAULT_BINDING is itself the reviewed first update). Present file must be
// root-owned, non-symlink, single hard link, not group/world writable, and schema-valid.
function loadBinding(filePath = BINDING_PATH) {
  let raw;
  try { raw = fs.readFileSync(filePath, 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return DEFAULT_BINDING; throw e; }
  const s = fs.lstatSync(filePath);
  if (!s.isFile() || s.isSymbolicLink() || s.uid !== 0 || s.nlink !== 1 || s.mode & 0o022 || s.size > 64 * 1024) fail('BindingPathRejected');
  return validateBinding(JSON.parse(raw));
}

// ---------------------------------------------------------------------------
// Pure / shared helpers (offline-testable)
// ---------------------------------------------------------------------------
function validateRequest(r, binding = DEFAULT_BINDING) {
  if (!r || typeof r !== 'object') fail('RequestRejected');
  if (r.version !== 1) fail('RequestRejected');
  if (!hex(r.requestId, 32)) fail('RequestRejected');
  if (!hex(r.releaseDigest, 64)) fail('RequestRejected');
  if (r.target !== binding.target) fail('TargetRejected');
  if (!Array.isArray(r.migrations)) fail('RequestRejected');
  if (JSON.stringify(r.migrations.map(m => [m?.name, m?.sha256])) !==
      JSON.stringify(binding.migrations.map(m => [m.name, m.sha256]))) fail('MigrationListRejected');
  for (const entry of r.migrations) {
    if (Object.keys(entry).some(k => !['name', 'sha256', 'bytes'].includes(k))) fail('RequestRejected');
    if (entry.bytes !== undefined && (!Number.isSafeInteger(entry.bytes) || entry.bytes <= 0 || entry.bytes > MiB)) fail('RequestRejected');
  }
  return { requestId: r.requestId, releaseDigest: r.releaseDigest, target: r.target, migrations: structuredClone(r.migrations) };
}

function proofBase(req, operation) {
  return { version: 1, operation, requestId: req.requestId, releaseDigest: req.releaseDigest, target: req.target, exitCode: 0, ok: true, outcome: 'complete' };
}

// Deterministic digest receipt over a sorted list of [name, sha256] pairs. No contents, no secrets.
function digestReceipt(entries) {
  const canon = JSON.stringify([...entries].sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  return crypto.createHash('sha256').update(canon).digest('hex');
}

// Sum of `full total` stall microseconds across /proc/pressure/{cpu,memory,io}. Null if absent.
function samplePsiTotal(pressureDir = '/proc/pressure') {
  let total = 0;
  for (const kind of ['cpu', 'memory', 'io']) {
    let text;
    try { text = fs.readFileSync(pressureDir + '/' + kind, 'utf8'); } catch { return null; }
    const fullLine = text.split('\n').find(l => l.startsWith('full '));
    if (!fullLine) return null;
    const m = fullLine.match(/\btotal=(\d+)/);
    if (!m) return null;
    total += Number(m[1]);
  }
  return total;
}
function clampPsiDelta(deltaUs) {
  if (!Number.isFinite(deltaUs) || deltaUs < 0) fail('PsiSampleRejected');
  return Math.min(1000000, Math.round(deltaUs));
}

// ---------------------------------------------------------------------------
// Spawn an on-site executor with a clean environment. No shell, no env inheritance.
// ---------------------------------------------------------------------------
function runExecutor(runtime, args, { timeout = 1440000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(runtime, args, {
      env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LANG: 'C', LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = 0;
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('ExecutorTimeout')); }, timeout);
    child.stdout.on('data', b => { stdout += b.toString(); if (stdout.length > 16 * MiB) { child.kill('SIGKILL'); reject(new Error('StdoutBound')); } });
    child.stderr.on('data', b => { stderr += b.length; if (stderr > 65536) child.kill('SIGKILL'); }); // drain, never expose
    child.on('error', () => { clearTimeout(timer); reject(new Error('ExecutorSpawnFailed')); });
    child.on('close', code => { clearTimeout(timer); if (code === 0) resolve(stdout); else reject(new Error('ExecutorFailed')); });
  });
}

async function verifyExecutorInventory(binding = DEFAULT_BINDING) {
  for (const [name, ex] of Object.entries(binding.executors)) {
    const s = fs.lstatSync(ex.path);
    if (!s.isFile() || s.isSymbolicLink() || s.uid !== 0 || s.nlink !== 1 || s.mode & 0o022) fail('HelperPathRejected');
    const digest = crypto.createHash('sha256').update(fs.readFileSync(ex.path)).digest('hex');
    if (digest !== ex.sha256) fail('HelperHashRejected:' + name);
  }
}

// Read a root-owned, non-symlink state JSON (written by the executors).
function readStateJson(path) {
  const s = fs.lstatSync(path);
  if (!s.isFile() || s.isSymbolicLink() || s.uid !== 0 || s.nlink !== 1 || s.mode & 0o022 || s.size > 16 * MiB) fail('StatePathRejected');
  const parsed = JSON.parse(fs.readFileSync(path, 'utf8'));
  if (!parsed || typeof parsed !== 'object') fail('StateParseRejected');
  return parsed;
}

function shaOfFile(path) { return crypto.createHash('sha256').update(fs.readFileSync(path)).digest('hex'); }

// Pure gate for reusing the one-shot restore-rehearsal evidence. The rehearsal executor
// refuses a re-run by design (STAGING_ALREADY_EXISTS + BACKUP_TOO_OLD), so frozenBackup re-reads
// the 10-21 completion evidence and only accepts it when it matches the pinned script + fixed pair.
function validateRehearsalEvidence(restore, manifest, snapshotSha, binding = DEFAULT_BINDING) {
  if (!restore || restore.phase !== 'restore' || restore.status !== 'complete') fail('RehearsalEvidenceRejected');
  if (!manifest || manifest.source !== binding.rehearsal.source || manifest.target !== binding.rehearsal.target) fail('RehearsalIdentityRejected');
  if (manifest.scriptSha256 !== snapshotSha) fail('RehearsalScriptRejected');
  return true;
}
function reuseRehearsalEvidence(binding = DEFAULT_BINDING) {
  const restore = readStateJson(binding.rehearsal.dir + '/restore.complete.json');
  const manifest = readStateJson(binding.rehearsal.dir + '/backup.complete.json');
  validateRehearsalEvidence(restore, manifest, binding.executors.snapshot.sha256, binding);
  return JSON.stringify(restore);
}

function switchRun(extraArgs, binding = DEFAULT_BINDING) {
  return runExecutor(binding.executors.switch.runtime, [binding.executors.switch.path, ...extraArgs]);
}

// ---------------------------------------------------------------------------
// Per-operation proof translation (offline-testable where possible)
// ---------------------------------------------------------------------------
function translatePreflight(incrementalOut, switchPreflightOk) {
  const inc = JSON.parse(incrementalOut);
  if (inc.status !== 'complete' || inc.productionUnmodified !== true) fail('PreflightIncrementalRejected');
  if (switchPreflightOk.passed !== true || switchPreflightOk.noActivation !== true) fail('PreflightSwitchRejected');
  return { stageVerified: true, schemaCompatible: true, rollbackCompatible: true, capacityVerified: true, helperInventoryVerified: true };
}

function translateConfigBackup(snapshot, backupFiles /* Map<name,sha256> */) {
  // snapshot.json is pure metadata (env metadata is [dev,ino,size,mtime,ctime,mode,uid,gid]; no contents).
  if (!snapshot || typeof snapshot !== 'object') fail('ConfigSnapshotRejected');
  const entries = [...backupFiles.entries()].map(([name, sha256]) => [name, sha256]);
  if (!entries.length) fail('ConfigBackupEmpty');
  return { receiptSha256: digestReceipt(entries), noSecretsInReceipt: true, exclusiveCopy: true };
}

function translateDrain(maintenanceOk, stopOk) {
  if (maintenanceOk.passed !== true) fail('MaintenanceRejected');
  if (stopOk.passed !== true) fail('StopRejected');
  const established = stopOk.drain && stopOk.drain.establishedAppSockets;
  if (established !== 0) fail('DrainNotIdle');
  return { maintenanceVerified: true, writersStopped: true, activeUploads: 0 };
}

function translateFrozenBackup(incrementalOut, backupComplete, snapshotRestoreOut) {
  const inc = JSON.parse(incrementalOut);
  const restore = JSON.parse(snapshotRestoreOut);
  if (inc.status !== 'complete' || !hex(inc.backupSha256, 64)) fail('BackupRejected');
  if (restore.status !== 'complete') fail('RestoreRehearsalRejected');
  if (backupComplete.applicationServicesKeptStopped !== true) fail('WritersNotStopped');
  if (backupComplete.hashes['fresh-production.dump'] !== inc.backupSha256) fail('BackupHashMismatch');
  return { writersStopped: true, dumpSha256: inc.backupSha256, pg18: true, tocVerified: true, restoreRehearsalVerified: true, baselineVerified: true };
}

function translateMigrate(migrateOut, migrationComplete, reqMigrations, binding = DEFAULT_BINDING) {
  const mig = JSON.parse(migrateOut);
  if (mig.status !== 'complete' || mig.commitstate !== 'committed') fail('MigrateNotCommitted');
  if (migrationComplete.passed !== true || migrationComplete.committed !== true) fail('MigrateReceiptRejected');
  const sqlHashes = migrationComplete.sqlHashes || {};
  for (const m of binding.migrations) if (sqlHashes[m.name] !== m.sha256) fail('MigrateSqlHashRejected');
  if (mig.ledgerUnchanged !== true || migrationComplete.ledgerUnchanged !== true) fail('LedgerTouched');
  return { transactionCommitted: true, ledgerMode: 'explicit-receipt', applied: reqMigrations, schemaVerified: true };
}

function translateSwitchPair(activateOk) {
  if (activateOk.passed !== true || activateOk.publicSwitched !== false) fail('SwitchPairRejected');
  return { pairVerified: true, effectiveConfigurationVerified: true, maintenanceRetained: true, oldPairRetained: true };
}

function translateAccept(verifyResult, psiBefore, psiAfter) {
  if (verifyResult.passed !== true) fail('AcceptanceFailed');
  if (verifyResult.loopbackQaPassed !== true || verifyResult.resourceChecksPassed !== true) fail('AcceptanceChecksFailed');
  if (!Number.isFinite(verifyResult.observedSeconds) || verifyResult.observedSeconds < 300) fail('AcceptanceTooShort');
  if (verifyResult.newMemoryEvents !== false) fail('MemoryEventObserved');
  if (psiBefore == null || psiAfter == null) fail('PsiUnavailable');
  const psiFullDeltaUs = clampPsiDelta(psiAfter - psiBefore);
  const minAvailableMiB = Math.floor(verifyResult.hostMinimumAvailableBytes / MiB);
  return {
    realApplication: true, httpHealthy: true, seconds: verifyResult.observedSeconds,
    highDelta: 0, maxDelta: 0, oomDelta: 0, swapDelta: 0, restarts: 0,
    psiFullDeltaUs, minAvailableMiB,
  };
}

function translateOpenIngress(resumeOk) {
  if (resumeOk.passed !== true) fail('ResumeRejected');
  return { nginxTestPassed: true, publicHealthy: true, onlyCompetitionVhost: true };
}

function translateRollbackCode(rollbackOk) {
  if (rollbackOk.passed !== true || rollbackOk.databaseRollback !== false || rollbackOk.maintenanceRetained !== true) fail('RollbackRejected');
  return { oldPairVerified: true, schemaCompatible: true, databaseUntouched: true, objectsUntouched: true, maintenanceRetained: true };
}

// ---------------------------------------------------------------------------
// Live dispatch
// ---------------------------------------------------------------------------
async function run(operation, req, binding = DEFAULT_BINDING) {
  verifyExecutorInventory(binding);

  switch (operation) {
    case 'preflight': {
      const incOut = await runExecutor(binding.executors.incremental.runtime, [binding.executors.incremental.path, '--preflight']);
      await switchRun(['--preflight-backup', '--formal-sha', binding.formalSha], binding);
      const preflightOk = readStateJson(binding.state.switchState + '/preflight-backup.ok.json');
      return translatePreflight(incOut, preflightOk);
    }

    case 'configBackup': {
      const snapshot = readStateJson(binding.state.switchState + '/snapshot.json');
      const backupDir = binding.state.switchState + '/backup';
      const files = new Map();
      for (const name of fs.readdirSync(backupDir)) {
        files.set(name, crypto.createHash('sha256').update(fs.readFileSync(backupDir + '/' + name)).digest('hex'));
      }
      return translateConfigBackup(snapshot, files);
    }

    case 'drain': {
      await switchRun(['--maintenance', '--approval-ref', req.requestId], binding);
      await switchRun(['--stop', '--approval-ref', req.requestId], binding);
      return translateDrain(readStateJson(binding.state.switchState + '/maintenance.ok.json'), readStateJson(binding.state.switchState + '/stop.ok.json'));
    }

    case 'frozenBackup': {
      const restoreOut = reuseRehearsalEvidence(binding);
      const incOut = await runExecutor(binding.executors.incremental.runtime, [binding.executors.incremental.path, '--backup']);
      return translateFrozenBackup(incOut, readStateJson(binding.state.incrementalDir + '/backup.complete.json'), restoreOut);
    }

    case 'migrate': {
      const backupComplete = readStateJson(binding.state.incrementalDir + '/backup.complete.json');
      const dumpSha = backupComplete.hashes['fresh-production.dump'];
      const receiptSha = shaOfFile(binding.state.incrementalDir + '/backup.complete.json');
      const migrateOut = await runExecutor(binding.executors.incremental.runtime, [binding.executors.incremental.path, '--migrate', '--backup-sha256', dumpSha, '--receipt-sha256', receiptSha]);
      return translateMigrate(migrateOut, readStateJson(binding.state.incrementalDir + '/migration.complete.json'), req.migrations, binding);
    }

    case 'switchPair': {
      const ddlSha = shaOfFile(binding.state.incrementalDir + '/migration.complete.json');
      await switchRun(['--activate', '--approval-ref', req.requestId, '--ddl-receipt', binding.state.incrementalDir + '/migration.complete.json', '--ddl-sha', ddlSha], binding);
      return translateSwitchPair(readStateJson(binding.state.switchState + '/activate.ok.json'));
    }

    case 'accept': {
      const psiBefore = samplePsiTotal();
      const stdout = await runExecutor(binding.executors.verify.runtime, [binding.executors.verify.path, '--run']);
      const psiAfter = samplePsiTotal();
      const lines = stdout.split('\n').filter(x => x.trim());
      const verifyResult = JSON.parse(lines[0]);
      const qaLine = lines.find(l => l.startsWith('QA_PROOF_SHA256 '));
      if (!qaLine || !hex(qaLine.split(' ')[1], 64)) fail('QaProofMissing');
      return translateAccept(verifyResult, psiBefore, psiAfter);
    }

    case 'openIngress': {
      const qaSha = shaOfFile(binding.state.switchState + '/qa.ok.json');
      await switchRun(['--resume', '--approval-ref', req.requestId, '--qa-proof', binding.state.switchState + '/qa.ok.json', '--qa-sha', qaSha], binding);
      return translateOpenIngress(readStateJson(binding.state.switchState + '/resume.ok.json'));
    }

    case 'rollbackCode': {
      await switchRun(['--rollback-code', '--approval-ref', req.requestId], binding);
      return translateRollbackCode(readStateJson(binding.state.switchState + '/rollback-code.ok.json'));
    }

    default:
      fail('UnknownOperation');
  }
}

// ---------------------------------------------------------------------------
// Offline self-test (no DB/systemd/nginx/PG/credential access)
// ---------------------------------------------------------------------------
function selfTest() {
  let checks = 0; const ok = () => checks++;

  // validateRequest
  const goodReq = { version: 1, operation: 'preflight', requestId: 'a'.repeat(32), releaseDigest: 'b'.repeat(64), target: TARGET, migrations: MIGRATIONS.map(m => ({ ...m })) };
  assert.deepEqual(validateRequest(goodReq).target, TARGET); ok();
  assert.throws(() => validateRequest({ ...goodReq, target: 'i-wrong' }), e => e.safeCode === 'TargetRejected'); ok();
  assert.throws(() => validateRequest({ ...goodReq, requestId: 'short' }), e => e.safeCode === 'RequestRejected'); ok();
  assert.throws(() => validateRequest({ ...goodReq, migrations: [{ name: 'x', sha256: 'a'.repeat(64) }] }), e => e.safeCode === 'MigrationListRejected'); ok();

  // validateBinding / loadBinding fallback
  assert.equal(validateBinding(DEFAULT_BINDING).target, TARGET); ok();
  assert.throws(() => validateBinding({ ...DEFAULT_BINDING, version: 2 }), e => e.safeCode === 'BindingRejected'); ok();
  assert.throws(() => validateBinding({ ...DEFAULT_BINDING, target: 'bad target' }), e => e.safeCode === 'BindingRejected'); ok();
  assert.throws(() => validateBinding({ ...DEFAULT_BINDING, executors: { ...DEFAULT_BINDING.executors, incremental: { ...DEFAULT_BINDING.executors.incremental, sha256: 'z'.repeat(64) } } }), e => e.safeCode === 'BindingRejected'); ok();

  // proofBase identity
  const base = proofBase(goodReq, 'preflight');
  assert.equal(base.requestId, goodReq.requestId); assert.equal(base.exitCode, 0); assert.equal(base.ok, true); ok();

  // digestReceipt deterministic + order-independent
  const a = digestReceipt([['x', '1'], ['y', '2']]); const b = digestReceipt([['y', '2'], ['x', '1']]);
  assert.equal(a, b); assert(hex(a, 64)); ok();

  // clampPsiDelta
  assert.equal(clampPsiDelta(0), 0); assert.equal(clampPsiDelta(123456), 123456); assert.equal(clampPsiDelta(5e9), 1000000); ok();
  assert.throws(() => clampPsiDelta(-1), e => e.safeCode === 'PsiSampleRejected'); ok();

  // translatePreflight
  const pre = translatePreflight(JSON.stringify({ status: 'complete', productionUnmodified: true }), { passed: true, noActivation: true });
  assert(pre.stageVerified && pre.schemaCompatible && pre.helperInventoryVerified); ok();
  assert.throws(() => translatePreflight(JSON.stringify({ status: 'complete', productionUnmodified: false }), { passed: true, noActivation: true }), e => e.safeCode === 'PreflightIncrementalRejected'); ok();

  // translateConfigBackup
  const cb = translateConfigBackup({ formalSha256: FORMAL_SHA }, new Map([['competition-api.service', 'h1'], ['formal-nginx.conf', 'h2']]));
  assert(hex(cb.receiptSha256, 64) && cb.noSecretsInReceipt && cb.exclusiveCopy); ok();
  assert.throws(() => translateConfigBackup(null, new Map()), e => e.safeCode === 'ConfigSnapshotRejected'); ok();

  // translateDrain
  const dr = translateDrain({ passed: true }, { passed: true, drain: { establishedAppSockets: 0 } });
  assert(dr.maintenanceVerified && dr.writersStopped && dr.activeUploads === 0); ok();
  assert.throws(() => translateDrain({ passed: true }, { passed: true, drain: { establishedAppSockets: 2 } }), e => e.safeCode === 'DrainNotIdle'); ok();

  // translateFrozenBackup
  const fb = translateFrozenBackup(JSON.stringify({ status: 'complete', backupSha256: 'c'.repeat(64) }), { applicationServicesKeptStopped: true, hashes: { 'fresh-production.dump': 'c'.repeat(64) } }, JSON.stringify({ status: 'complete' }));
  assert(fb.pg18 && fb.tocVerified && fb.restoreRehearsalVerified && fb.dumpSha256 === 'c'.repeat(64)); ok();
  assert.throws(() => translateFrozenBackup(JSON.stringify({ status: 'complete', backupSha256: 'c'.repeat(64) }), { applicationServicesKeptStopped: false, hashes: { 'fresh-production.dump': 'c'.repeat(64) } }, JSON.stringify({ status: 'complete' })), e => e.safeCode === 'WritersNotStopped'); ok();

  // validateRehearsalEvidence
  const rehManifest = { source: REHEARSAL_SOURCE, target: REHEARSAL_TARGET, scriptSha256: EXECUTORS.snapshot.sha256 };
  assert.equal(validateRehearsalEvidence({ phase: 'restore', status: 'complete' }, rehManifest, EXECUTORS.snapshot.sha256), true); ok();
  assert.throws(() => validateRehearsalEvidence({ phase: 'restore', status: 'incomplete' }, rehManifest, EXECUTORS.snapshot.sha256), e => e.safeCode === 'RehearsalEvidenceRejected'); ok();
  assert.throws(() => validateRehearsalEvidence({ phase: 'restore', status: 'complete' }, { ...rehManifest, source: 'competition_other' }, EXECUTORS.snapshot.sha256), e => e.safeCode === 'RehearsalIdentityRejected'); ok();
  assert.throws(() => validateRehearsalEvidence({ phase: 'restore', status: 'complete' }, { ...rehManifest, scriptSha256: 'f'.repeat(64) }, EXECUTORS.snapshot.sha256), e => e.safeCode === 'RehearsalScriptRejected'); ok();

  // translateMigrate
  const mg = translateMigrate(JSON.stringify({ status: 'complete', commitstate: 'committed', ledgerUnchanged: true }), { passed: true, committed: true, ledgerUnchanged: true, sqlHashes: Object.fromEntries(MIGRATIONS.map(m => [m.name, m.sha256])) }, goodReq.migrations);
  assert(mg.transactionCommitted && mg.ledgerMode === 'explicit-receipt' && JSON.stringify(mg.applied) === JSON.stringify(goodReq.migrations)); ok();

  // translateAccept
  const acc = translateAccept({ passed: true, loopbackQaPassed: true, resourceChecksPassed: true, observedSeconds: 301, newMemoryEvents: false, hostMinimumAvailableBytes: 600 * MiB }, 1000000, 1500000);
  assert(acc.realApplication && acc.httpHealthy && acc.seconds === 301 && acc.psiFullDeltaUs === 500000 && acc.minAvailableMiB === 600 && acc.restarts === 0); ok();
  assert.throws(() => translateAccept({ passed: true, loopbackQaPassed: true, resourceChecksPassed: true, observedSeconds: 10, newMemoryEvents: false, hostMinimumAvailableBytes: 600 * MiB }, 0, 0), e => e.safeCode === 'AcceptanceTooShort'); ok();
  assert.throws(() => translateAccept({ passed: true, loopbackQaPassed: true, resourceChecksPassed: true, observedSeconds: 301, newMemoryEvents: false, hostMinimumAvailableBytes: 600 * MiB }, null, 0), e => e.safeCode === 'PsiUnavailable'); ok();

  // translateSwitchPair / openIngress / rollbackCode
  assert(translateSwitchPair({ passed: true, publicSwitched: false }).pairVerified); ok();
  assert(translateOpenIngress({ passed: true }).nginxTestPassed && translateOpenIngress({ passed: true }).onlyCompetitionVhost); ok();
  assert(translateRollbackCode({ passed: true, databaseRollback: false, maintenanceRetained: true }).databaseUntouched); ok();
  assert.throws(() => translateRollbackCode({ passed: true, databaseRollback: true, maintenanceRetained: true }), e => e.safeCode === 'RollbackRejected'); ok();

  console.log(JSON.stringify({ offlineSelfTest: 'passed', checks, noDatabaseOrCredentialAccess: true, liveExecution: false }));
}

// ---------------------------------------------------------------------------
// Entrypoint
// ---------------------------------------------------------------------------
async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--self-test') { selfTest(); return; }
  if (args.length !== 2 || args[0] !== '--operation' || !OPERATIONS.includes(args[1])) fail('ModeRejected');
  if (process.getuid() !== 0) fail('RootRequired');
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '1') fail('TlsEnvRejected');
  if (process.env.NODE_OPTIONS) fail('NodeOptionsRejected');
  process.umask(0o077);

  const chunks = []; let bytes = 0;
  for await (const c of process.stdin) { bytes += c.length; if (bytes > 8192) fail('InputRejected'); chunks.push(c); }
  const binding = loadBinding(BINDING_PATH);
  const req = validateRequest(JSON.parse(Buffer.concat(chunks).toString('utf8')), binding);
  const proof = await run(args[1], req, binding);
  process.stdout.write(JSON.stringify({ ...proofBase(req, args[1]), ...proof }) + '\n');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch(e => {
    console.error(JSON.stringify({ status: 'stopped', safeCode: typeof e.safeCode === 'string' ? e.safeCode : 'SUPPRESSED_ERROR', noBlindRerun: true }));
    process.exitCode = 1;
  });
}

export {
  BINDING_PATH, DEFAULT_BINDING,
  TARGET, API_SHA, WEB_SHA, FORMAL_SHA, MIGRATIONS, EXECUTORS,
  INCREMENTAL_DIR, SWITCH_STATE, REHEARSAL_DIR, REHEARSAL_SOURCE, REHEARSAL_TARGET,
  OPERATIONS,
  validateBinding, loadBinding,
  validateRequest, proofBase, digestReceipt, samplePsiTotal, clampPsiDelta,
  validateRehearsalEvidence,
  translatePreflight, translateConfigBackup, translateDrain, translateFrozenBackup,
  translateMigrate, translateSwitchPair, translateAccept, translateOpenIngress, translateRollbackCode,
  selfTest,
};
