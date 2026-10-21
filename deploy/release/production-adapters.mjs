// Offline integration boundary. Not wired into receiver or executeProduction.
// The host helper implementing this protocol has NOT been supplied or installed.
import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { spawn } from 'node:child_process';
import { migrations } from './release-plan.mjs';

export const HELPER = '/opt/competition-release-controller/production-helper.mjs';
export const OPERATIONS = Object.freeze(['preflight', 'configBackup', 'drain', 'frozenBackup', 'migrate', 'switchPair', 'accept', 'openIngress', 'rollbackCode']);
export const STEPS = Object.freeze(OPERATIONS.slice(0, -1));
const hex = (s, n) => typeof s === 'string' && new RegExp(`^[a-f0-9]{${n}}$`).test(s);
const fail = code => { throw new Error(code); };
function identity(a, b) { return a?.requestId === b.requestId && a.releaseDigest === b.releaseDigest && a.target === b.target; }
function negativeObservation(p, op, request) {
  return op === 'accept' && identity(p, request) && p.version === 1 && p.operation === op &&
    p.exitCode === 0 && p.outcome === 'complete' && p.observationComplete === true && p.ok === false;
}
function requestValid(r) {
  if (!hex(r?.requestId, 32) || !hex(r.releaseDigest, 64) || !/^i-[a-zA-Z0-9]+$/.test(r.target || '') ||
    !Array.isArray(r.migrations) || (r.migrations.length && JSON.stringify(r.migrations.map(x => [x?.name, x?.sha256])) !== JSON.stringify(migrations))) fail('RequestRejected');
  for (const entry of r.migrations) {
    if (Object.keys(entry).some(k => !['name', 'sha256', 'bytes'].includes(k)) ||
      (entry.bytes !== undefined && (!Number.isSafeInteger(entry.bytes) || entry.bytes <= 0 || entry.bytes > 1024 * 1024))) fail('RequestRejected');
  }
}
function proofValid(p, op, r) {
  if (!identity(p, r) || p.operation !== op || p.version !== 1 || p.ok !== true || p.exitCode !== 0 || p.outcome !== 'complete') fail('HelperProofRejected');
  const checks = {
    preflight: () => p.stageVerified === true && p.schemaCompatible === true && p.rollbackCompatible === true && p.capacityVerified === true && p.helperInventoryVerified === true,
    configBackup: () => hex(p.receiptSha256, 64) && p.noSecretsInReceipt === true && p.exclusiveCopy === true,
    drain: () => p.maintenanceVerified === true && p.writersStopped === true && p.activeUploads === 0,
    frozenBackup: () => p.writersStopped === true && hex(p.dumpSha256, 64) && p.pg18 === true && p.tocVerified === true && p.restoreRehearsalVerified === true && p.baselineVerified === true,
    migrate: () => p.transactionCommitted === true && p.ledgerMode === 'explicit-receipt' && JSON.stringify(p.applied) === JSON.stringify(r.migrations) && p.schemaVerified === true,
    switchPair: () => p.pairVerified === true && p.effectiveConfigurationVerified === true && p.maintenanceRetained === true && p.oldPairRetained === true,
    accept: () => p.realApplication === true && p.httpHealthy === true && Number.isFinite(p.seconds) && p.seconds >= 300 &&
      ['highDelta', 'maxDelta', 'oomDelta', 'swapDelta', 'restarts'].every(k => p[k] === 0) &&
      Number.isSafeInteger(p.psiFullDeltaUs) && p.psiFullDeltaUs >= 0 && p.psiFullDeltaUs <= 1000000 && Number.isFinite(p.minAvailableMiB) && p.minAvailableMiB >= 512,
    openIngress: () => p.nginxTestPassed === true && p.publicHealthy === true && p.onlyCompetitionVhost === true,
    rollbackCode: () => p.oldPairVerified === true && p.schemaCompatible === true && p.databaseUntouched === true && p.objectsUntouched === true && p.maintenanceRetained === true,
  };
  if (!checks[op]?.()) fail('HelperProofRejected');
}

// Factory takes a root-owned, reviewed installation identity, never build inputs.
// No CLI. Every call rechecks identity, hash and authorization before spawning.
export function fixedHelperAdapter({ helperSha256, target, authorization, signal, now = () => Math.floor(Date.now() / 1000) }) {
  authorization = structuredClone(authorization);
  return async (operation, request) => {
    requestValid(request);
    if (!OPERATIONS.includes(operation) || !hex(helperSha256, 64) || target !== request.target || process.getuid() !== 0) fail('HelperConfigurationRejected');
    if (!identity(authorization, request) || authorization.helperSha256 !== helperSha256 || authorization.snapshotGate !== 'independently-cleared' || authorization.installationVerified !== true ||
      authorization.productionApproved !== true || !Number.isSafeInteger(authorization.expiresAt) || now() >= authorization.expiresAt) fail('ProductionNotAuthorized');
    for (const dir of ['/opt', '/opt/competition-release-controller']) {
      const s = await lstat(dir);
      if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== 0 || s.mode & 0o022) fail('HelperPathRejected');
    }
    const h = await open(HELPER, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const s = await h.stat();
      if (!s.isFile() || s.uid !== 0 || s.nlink !== 1 || s.mode & 0o022 || s.size > 1024 * 1024) fail('HelperPathRejected');
      if (createHash('sha256').update(await h.readFile()).digest('hex') !== helperSha256) fail('HelperHashRejected');
    } finally { await h.close(); }
    const payload = JSON.stringify({ version: 1, operation, requestId: request.requestId, releaseDigest: request.releaseDigest, target, migrations: request.migrations });
    if (Buffer.byteLength(payload) > 8192) fail('HelperInputRejected');
    if (signal?.aborted || now() >= authorization.expiresAt || (operation === 'rollbackCode' && (authorization.codeRollbackApproved !== true ||
      !Number.isSafeInteger(authorization.rollbackBefore) || now() >= authorization.rollbackBefore))) fail('ProductionNotAuthorized');
    const deadline = operation === 'rollbackCode' ? Math.min(authorization.expiresAt, authorization.rollbackBefore) : authorization.expiresAt;
    // No env inheritance, shell, runtime-package scripts, arbitrary paths or argv.
    const child = spawn('/usr/bin/node', [HELPER, '--operation', operation], { cwd: '/opt/competition-release-controller', env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    const p = await collectHelperResult(child, { payload, deadline, now, signal });
    try { if (!negativeObservation(p, operation, request)) proofValid(p, operation, request); }
    catch { fail('HelperOutcomeUncertain'); }
    return p;
  };
}

// Separately testable bounded I/O collector. It cannot create a process or choose
// a command. Tests pass a local synthetic child; production factory is fixed above.
export async function collectHelperResult(child, { payload, deadline, now, signal }) {
    return await new Promise((resolve, reject) => {
      const chunks = []; let bytes = 0, stderrBytes = 0, stopped = false;
      const stop = () => { stopped = true; try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
      const timer = setTimeout(stop, Math.min(1500, Math.max(0, deadline - now())) * 1000);
      signal?.addEventListener('abort', stop, { once: true });
      if (signal?.aborted) stop();
      const clean = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); };
      child.stdout.on('data', b => { bytes += b.length; if (bytes > 16384) stop(); else chunks.push(b); });
      // Drain but never expose stderr: DB/provider exceptions may contain secrets.
      child.stderr.on('data', b => { stderrBytes += b.length; if (stderrBytes > 65536) stop(); });
      child.stdin.on('error', stop);
      child.on('error', () => { clean(); reject(new Error('HelperOutcomeUncertain')); });
      child.on('close', code => {
        clean();
        if (stopped || code !== 0 || now() >= deadline) return reject(new Error('HelperOutcomeUncertain'));
        try { resolve(JSON.parse(Buffer.concat(chunks))); }
        catch { reject(new Error('HelperOutcomeUncertain')); }
      });
      child.stdin.end(payload);
    });
}

// State machine shared by the future host adapter and offline fault exercises.
// journal must persist/fsync each intent BEFORE invoke; callers retain their lock.
// A helper exception/nonzero/partial response is uncertain, never auto-retried.
export async function runAdapterSequence({ request, approval, invoke, journal, now, stopRequested = () => false }) {
  requestValid(request);
  if (!identity(approval, request) || approval.status !== 'approved' || approval.initiator === approval.approver ||
    !['204656371', '243102818'].includes(approval.initiator) || !['204656371', '243102818'].includes(approval.approver) ||
    !Number.isSafeInteger(approval.expiresAt) || !Number.isSafeInteger(approval.rollbackBefore)) fail('ApprovalRejected');
  request = structuredClone(request); approval = structuredClone(approval);
  const completed = [];
  let operation = 'none', uncertain = false, invoked = false;
  let journalFailed = false;
  const persist = async x => { try { await journal(x); } catch { journalFailed = true; fail('JournalUnavailable'); } };
  const allowed = () => now() < approval.expiresAt && !stopRequested();
  try {
    for (operation of STEPS) {
      invoked = false;
      if (!allowed()) fail('StopBoundary');
      await persist({ operation, state: 'intent', requestId: request.requestId, releaseDigest: request.releaseDigest });
      if (!allowed()) fail('StopBoundary');
      invoked = true;
      const proof = await invoke(operation, structuredClone(request));
      // Acceptance is observational. A complete negative observation is a known
      // failure, unlike a thrown/partial helper result. It may permit code rollback.
      if (negativeObservation(proof, operation, request)) invoked = false;
      proofValid(proof, operation, request);
      // Keep only verified facts, not provider output or user data, in the journal.
      completed.push(operation); invoked = false;
      await persist({ operation, state: 'verified' });
      if (!allowed()) fail('StopBoundary');
    }
    await persist({ state: 'complete', requestId: request.requestId, releaseDigest: request.releaseDigest });
    return { completed: true, rolledBack: false };
  } catch {
    if (journalFailed) fail('JournalUnavailableReadOnlyReviewRequired');
    uncertain = invoked;
    // Only a KNOWN completed pair switch can be compensated, never an uncertain
    // switch/DDL/helper result. No data restore, no ingress opening on rollback.
    const rollback = !uncertain && completed.includes('switchPair') && !completed.includes('openIngress') && allowed() &&
      now() < approval.rollbackBefore && approval.codeRollbackApproved === true;
    await persist({ operation, state: 'stopped', uncertain, recovery: rollback ? 'code-only-compensation' : 'read-only-review' });
    if (rollback) {
      await persist({ operation: 'rollbackCode', state: 'intent' });
      if (!allowed() || now() >= approval.rollbackBefore) return { completed: false, rolledBack: false, recovery: 'read-only-review' };
      try {
        const p = await invoke('rollbackCode', structuredClone(request)); proofValid(p, 'rollbackCode', request);
        if (!allowed() || now() >= approval.rollbackBefore) fail('RollbackDeadlineExceeded');
        await persist({ operation: 'rollbackCode', state: 'verified' });
        return { completed: false, rolledBack: true, maintenanceRetained: true };
      } catch {
        if (journalFailed) fail('JournalUnavailableReadOnlyReviewRequired');
        await persist({ operation: 'rollbackCode', state: 'uncertain', recovery: 'read-only-review' });
      }
    }
    return { completed: false, rolledBack: false, recovery: 'read-only-review' };
  }
}
