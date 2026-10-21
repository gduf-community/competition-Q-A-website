// Pure state transition, called ONLY after JWT signature/identity/digest validation.
// Persist atomically under an exclusive receiver lock before acknowledging any event.
// This module does not execute a deployment, accept plaintext web input or install policy.
export function transition(state, event, policy, now) {
  const reject = () => { throw new Error('ReleaseApprovalRejected'); };
  const ids = policy?.adminActorIds;
  if (!Array.isArray(ids) || ids.length !== 2 || new Set(ids).size !== 2
    || !ids.every(x => typeof x === 'string' && /^[1-9][0-9]*$/.test(x))
    || !Number.isSafeInteger(now) || !ids.includes(event?.actorId)
    || !['initiate', 'approve', 'revoke'].includes(event?.operation)
    || !/^[a-f0-9]{32}$/.test(event.requestId || '') || !/^[a-f0-9]{64}$/.test(event.releaseDigest || '')
    || typeof policy.target !== 'string' || !policy.target || event.target !== policy.target
    || !/^[1-9][0-9]*$/.test(event.runId || '') || event.runAttempt !== 1
    || !Number.isSafeInteger(event.expiresAt) || event.expiresAt <= now || event.expiresAt > now + 900) reject();
  if (event.operation === 'initiate') {
    // No in-place replacement: revoke/expire the old request, then allocate a NEW id.
    // A durable global consumed-request/run ledger is additionally required by receiver.
    if (state && (state.requestId === event.requestId || state.runs.includes(event.runId)
      || (!['revoked', 'expired'].includes(state.status) && state.expiresAt > now))) reject();
    return { version: 1, requestId: event.requestId, releaseDigest: event.releaseDigest,
      target: event.target, initiator: event.actorId, approver: null, status: 'awaiting-peer',
      expiresAt: event.expiresAt, runs: [event.runId], productionExecutionAllowed: false };
  }
  if (!state || state.requestId !== event.requestId || state.releaseDigest !== event.releaseDigest
    || state.target !== event.target || state.expiresAt <= now || state.runs.includes(event.runId)
    || !['awaiting-peer', 'approved'].includes(state.status)) reject();
  if (event.operation === 'approve' && (state.status !== 'awaiting-peer' || event.actorId === state.initiator)) reject();
  return { ...state, approver: event.operation === 'approve' ? event.actorId : state.approver,
    status: event.operation === 'approve' ? 'approved' : 'revoked',
    expiresAt: Math.min(state.expiresAt, event.expiresAt), runs: [...state.runs, event.runId],
    productionExecutionAllowed: false };
}
