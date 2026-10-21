import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transition } from './approval-gate.mjs';
const now = 100;
const policy = { adminActorIds: ['1', '2'], target: 'synthetic-instance' };
const first = { actorId: '1', operation: 'initiate', requestId: 'a'.repeat(32), releaseDigest: 'b'.repeat(64),
  target: policy.target, runId: '10', runAttempt: 1, expiresAt: 200 };
const approve = { ...first, actorId: '2', operation: 'approve', runId: '11' };
test('either of two distinct admins can initiate; peer approval cannot authorize production by itself', () => {
  for (const [a,b] of [['1','2'],['2','1']]) {
    const s = transition(null, { ...first, actorId: a }, policy, now);
    const result = transition(s, { ...approve, actorId: b }, policy, now);
    assert.equal(result.status, 'approved'); assert.equal(result.productionExecutionAllowed, false);
  }
});
for (const change of [{ actorId: '1' }, { actorId: '3' }, { requestId: 'c'.repeat(32) },
  { releaseDigest: 'c'.repeat(64) }, { target: 'other' }, { runId: '10' }, { runAttempt: 2 }, { expiresAt: 100 }]) {
  test(`reject peer approval ${JSON.stringify(change)}`, () => {
    assert.throws(() => transition(transition(null, first, policy, now), { ...approve, ...change }, policy, now), /Rejected/);
  });
}
test('approval replay, revoked request and expired request rejected', () => {
  const s = transition(null, first, policy, now);
  const approved = transition(s, approve, policy, now);
  assert.throws(() => transition(approved, { ...approve, runId: '12' }, policy, now), /Rejected/);
  const revoked = transition(s, { ...approve, operation: 'revoke' }, policy, now);
  assert.throws(() => transition(revoked, { ...approve, runId: '12' }, policy, now), /Rejected/);
  assert.throws(() => transition(s, { ...approve, expiresAt: 300 }, policy, 200), /Rejected/);
});
test('active replacement refused, new request after revocation invalidates old approval', () => {
  const s = transition(null, first, policy, now);
  const next = { ...first, requestId: 'd'.repeat(32), runId: '20' };
  assert.throws(() => transition(s, next, policy, now), /Rejected/);
  const revoked = transition(s, { ...approve, operation: 'revoke' }, policy, now);
  const replaced = transition(revoked, next, policy, now);
  assert.throws(() => transition(replaced, approve, policy, now), /Rejected/);
});
test('missing or duplicate policy identities never enable approval', () => {
  for (const p of [{}, { adminActorIds: ['1','1'] }, { adminActorIds: ['1'] }]) {
    assert.throws(() => transition(null, first, p, now), /Rejected/);
  }
});
