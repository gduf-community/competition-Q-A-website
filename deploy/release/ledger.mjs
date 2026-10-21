import { open, lstat, rename, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { transition } from './approval-gate.mjs';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const encode = value => Buffer.from(JSON.stringify(value) + '\n');
const initial = () => ({ version: 1, state: null, requests: [], runs: [], nonces: [], receipts: [] });
async function safeRead(file, uid) {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const s = await handle.stat();
    if (!s.isFile() || s.uid !== uid || (s.mode & 0o077) !== 0 || s.nlink !== 1 || s.size > 8 * 1024 * 1024) throw new Error();
    return await handle.readFile();
  } finally { await handle?.close(); }
}
async function syncDirectory(root) { const h = await open(root, constants.O_RDONLY); try { await h.sync(); } finally { await h.close(); } }
async function exclusiveWrite(file, bytes) {
  const h = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await h.writeFile(bytes); await h.sync(); } finally { await h.close(); }
}
async function rootCheck(root, uid) {
  const s = await lstat(root);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== uid || (s.mode & 0o077) !== 0) throw new Error();
}
function parse(bytes) {
  const x = JSON.parse(bytes);
  if (x.version !== 1 || !['requests','runs','nonces','receipts'].every(k => Array.isArray(x[k]))
    || x.receipts.length !== x.runs.length || x.runs.length !== x.nonces.length
    || x.runs.length > 10000 || new Set(x.runs).size !== x.runs.length
    || new Set(x.nonces).size !== x.nonces.length) throw new Error();
  return x;
}
async function current(root, uid) {
  try { const bytes = await safeRead(path.join(root, 'ledger.json'), uid); return { bytes, data: parse(bytes) }; }
  catch (e) { if (e.code === 'ENOENT') return { bytes: encode(initial()), data: initial() }; throw e; }
}
// Internal entry accepts ONLY the result of verifyApproval. No CLI accepts raw events.
// Fault hook is for synthetic crash tests, never supplied by the fixed receiver.
export async function recordVerifiedEvent(root, event, policy, now, fault = () => {}) {
  const uid = process.getuid();
  await rootCheck(root, uid);
  const lock = path.join(root, 'lock');
  let locked = false, prepared = false;
  try {
    await exclusiveWrite(lock, encode({ pid: process.pid })); locked = true;
    await syncDirectory(root);
    const old = await current(root, uid);
    const x = old.data;
    if (!/^[a-f0-9]{32}$/.test(event.nonce || '') || !/^[a-f0-9]{64}$/.test(event.envelopeSha256 || '')
      || x.runs.includes(event.runId) || x.nonces.includes(event.nonce) || x.runs.length >= 10000
      || (event.operation === 'initiate' && x.requests.includes(event.requestId))) throw new Error();
    const state = transition(x.state, event, policy, now);
    const next = { ...x, state, requests: event.operation === 'initiate' ? [...x.requests, event.requestId] : x.requests,
      runs: [...x.runs, event.runId], nonces: [...x.nonces, event.nonce],
      receipts: [...x.receipts, { envelopeSha256: event.envelopeSha256, requestId: event.requestId,
        actorId: event.actorId, operation: event.operation, status: state.status, recordedAt: now }] };
    const bytes = encode(next);
    const pending = encode({ before: digest(old.bytes), after: digest(bytes) });
    await exclusiveWrite(path.join(root, 'pending.json'), pending); prepared = true;
    await syncDirectory(root); await fault('prepared');
    await exclusiveWrite(path.join(root, 'next.json'), bytes); await fault('written');
    await rename(path.join(root, 'next.json'), path.join(root, 'ledger.json'));
    await syncDirectory(root); await fault('committed');
    await unlink(path.join(root, 'pending.json')); await syncDirectory(root);
    await unlink(lock); locked = false; await syncDirectory(root);
    return { status: state.status, requestId: state.requestId, productionExecutionAllowed: false };
  } catch {
    // A possibly committed transaction leaves lock/WAL intact. Do not rerun/auto-unlock.
    if (locked && !prepared) { await unlink(lock); await syncDirectory(root); }
    throw new Error('ReleaseLedgerStopped');
  }
}
// Read-only recovery classification. Operator must inspect under a separately approved
// recovery procedure; a PID not existing is NOT sufficient authorization to remove locks.
export async function inspectRecovery(root) {
  try {
    const uid = process.getuid(); await rootCheck(root, uid);
    const old = await current(root, uid);
    const p = JSON.parse(await safeRead(path.join(root, 'pending.json'), uid));
    const hash = digest(old.bytes);
    return { state: hash === p.after ? 'commit-present' : hash === p.before ? 'prepare-not-committed' : 'unknown',
      automaticRecoveryAllowed: false, productionExecutionAllowed: false };
  } catch { return { state: 'unknown', automaticRecoveryAllowed: false, productionExecutionAllowed: false }; }
}
export async function recordedRuns(root) {
  const uid = process.getuid(); await rootCheck(root, uid);
  for (const name of ['lock', 'pending.json', 'next.json']) {
    try { await lstat(path.join(root, name)); }
    catch (error) { if (error.code === 'ENOENT') continue; throw new Error('ReleaseRecoveryRequired'); }
    throw new Error('ReleaseRecoveryRequired');
  }
  return new Set((await current(root, uid)).data.runs);
}
export async function approvedState(root, policy, now) {
  await recordedRuns(root); // Recovery markers block reads as well as writes.
  const state=(await current(root,process.getuid())).data.state;
  if(!state || state.status!=='approved' || state.target!==policy.target || state.expiresAt<=now
    || !policy.adminActorIds.includes(state.initiator) || !policy.adminActorIds.includes(state.approver)
    || state.initiator===state.approver)throw new Error('ApprovalNotReady');
  return state;
}
