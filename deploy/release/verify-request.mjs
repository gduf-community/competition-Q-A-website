import { createHash, createPublicKey, verify } from 'node:crypto';
import { REPOSITORY, ADMIN_ACTOR_IDS } from './admin-gate.mjs';
const fail = () => { throw new Error('ReleaseRequestRejected'); };
const same = (actual, expected) => { if (typeof expected !== 'string' || !expected || actual !== expected) fail(); };
function decode(part) {
  if (!/^[a-zA-Z0-9_-]+$/.test(part)) fail();
  return Buffer.from(part, 'base64url');
}
// Pure verifier: caller supplies only keys fetched from the FIXED GitHub JWKS endpoint,
// never a jku/x5u URL from an untrusted token. No production action is implemented here.
function verifyEnvelope({ token, manifestBytes, jwks, policy, now = Math.floor(Date.now() / 1000) }) {
  if (typeof token !== 'string' || token.length > 32768 || !Buffer.isBuffer(manifestBytes)
    || manifestBytes.length > 16384 || manifestBytes.length === 0) fail();
  const parts = token.split('.'); if (parts.length !== 3) fail();
  let h, c;
  try { h = JSON.parse(decode(parts[0])); c = JSON.parse(decode(parts[1])); } catch { fail(); }
  if (h.alg !== 'RS256' || h.typ !== 'JWT' || typeof h.kid !== 'string'
    || h.jku || h.x5u || h.jwk || h.crit || !Array.isArray(jwks?.keys) || jwks.keys.length > 20) fail();
  const keys = jwks.keys.filter(k => k.kid === h.kid && k.kty === 'RSA' && k.use === 'sig' && k.alg === 'RS256');
  if (keys.length !== 1) fail();
  try {
    const key = createPublicKey({ key: keys[0], format: 'jwk' });
    if ((key.asymmetricKeyDetails?.modulusLength || 0) < 2048
      || !verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), key, decode(parts[2]))) fail();
  } catch { fail(); }
  same(c.iss, 'https://token.actions.githubusercontent.com');
  const digest = createHash('sha256').update(manifestBytes).digest('hex');
  same(c.aud, `urn:competition-release:sha256:${digest}`);
  same(c.repository, REPOSITORY); same(c.repository_id, policy.repositoryId);
  same(c.repository_owner_id, policy.ownerId); same(c.repository_visibility, 'private');
  same(c.ref, 'refs/heads/main'); same(c.event_name, 'workflow_dispatch'); same(c.run_attempt, '1');
  same(c.sub, policy.subject); same(c.job_workflow_ref, policy.jobWorkflowRef);
  same(c.job_workflow_sha, policy.controllerSha);
  if (!/^[a-f0-9]{40}$/.test(c.workflow_sha || '')) fail();
  if (!Number.isSafeInteger(c.exp) || !Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.nbf)
    || c.exp <= now || c.nbf > now || c.iat > now || now - c.iat > 600 || c.exp - c.iat > 600
    || !Array.isArray(policy.adminActorIds) || policy.adminActorIds.length !== 2
    || !ADMIN_ACTOR_IDS.every(id => policy.adminActorIds.includes(id)) || !policy.adminActorIds.includes(c.actor_id)) fail();
  let m; try { m = JSON.parse(manifestBytes); } catch { fail(); }
  return { m, c, digest };
}
export function verifyRequest(options) {
  const { m, c, digest } = verifyEnvelope(options);
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (!m || Object.keys(m).sort().join(',') !== 'actorId,expiresAt,plan,releaseId,runId,version'
    || m.version !== 1 || !/^[0-9a-f]{32}$/.test(m.releaseId)
    || m.actorId !== c.actor_id || m.runId !== c.run_id || !/^[1-9][0-9]*$/.test(m.runId)
    || !Number.isSafeInteger(m.expiresAt) || m.expiresAt <= now || m.expiresAt > c.exp) fail();
  if (m.plan?.purpose !== 'competition-release-plan-only' || m.plan?.executionEnabled !== false) fail();
  // Package verification remains mandatory before staging; a signed plan is not a
  // backup receipt, migration approval or permission to bypass an existing denial.
  return { releaseId: m.releaseId, manifestSha256: digest, actorId: m.actorId, runId: m.runId,
    expiresAt: m.expiresAt, plan: m.plan, productionExecutionAllowed: false };
}

export function verifyApproval(options) {
  const { m, c, digest } = verifyEnvelope(options);
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const keys = 'actorId,expiresAt,nonce,operation,releaseDigest,requestExpiresAt,requestId,runId,target,version';
  if (!m || Object.keys(m).sort().join(',') !== keys || m.version !== 2
    || !['initiate','approve','revoke'].includes(m.operation)
    || !/^[a-f0-9]{32}$/.test(m.requestId || '') || !/^[a-f0-9]{32}$/.test(m.nonce || '')
    || !/^[a-f0-9]{64}$/.test(m.releaseDigest || '') || m.target !== options.policy.target
    || m.actorId !== c.actor_id || m.runId !== c.run_id || !/^[1-9][0-9]*$/.test(m.runId || '')
    || !Number.isSafeInteger(m.expiresAt) || m.expiresAt <= now || m.expiresAt > c.exp
    || !Number.isSafeInteger(m.requestExpiresAt) || m.requestExpiresAt <= now || m.requestExpiresAt > now + 900) fail();
  return { ...m, expiresAt: m.requestExpiresAt, runAttempt: 1, envelopeSha256: digest };
}
