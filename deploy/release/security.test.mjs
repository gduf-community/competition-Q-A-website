import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { checkAdmin, REPOSITORY } from './admin-gate.mjs';
import { verifyRequest } from './verify-request.mjs';
const context = { GITHUB_REPOSITORY: REPOSITORY, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
  GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '456', GITHUB_ACTOR: 'synthetic-admin', GITHUB_TRIGGERING_ACTOR: 'synthetic-admin', GITHUB_ACTOR_ID: '204656371', GH_TOKEN: 'synthetic-only' };
const admin = { permission: 'admin', role_name: 'admin', user: { id: 204656371, login: 'synthetic-admin' } };
test('actual permission endpoint shape accepts admin; token sent only to fixed API', async () => {
  const result = await checkAdmin(context, async (url, options) => {
    assert.equal(url, `https://api.github.com/repos/${REPOSITORY}/collaborators/synthetic-admin/permission`);
    assert.equal(options.redirect, 'error'); return new Response(JSON.stringify(admin));
  });
  assert.equal(result.adminVerified, true);
});
for (const permission of ['write', 'maintain', 'read', 'none', undefined]) test(`reject role ${permission}`, async () => {
  await assert.rejects(checkAdmin(context, async () => new Response(JSON.stringify({ ...admin, permission }))), /Rejected/);
});
for (const status of [401, 403, 404, 429, 500]) test(`admin lookup ${status} fails closed`, async () => {
  await assert.rejects(checkAdmin(context, async () => new Response('synthetic-secret', { status })), /Rejected/);
});
for (const override of [{ GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_TRIGGERING_ACTOR: 'other-admin' },
  { GITHUB_EVENT_NAME: 'push' }, { GITHUB_REF: 'refs/heads/feature' }, { GITHUB_REPOSITORY: 'other/repo' }]) {
  test(`reject context ${JSON.stringify(override)}`, async () => {
    await assert.rejects(checkAdmin({ ...context, ...override }, () => { throw new Error('MustNotFetch'); }), /ContextRejected/);
  });
}
test('admin user id must match signed run identity', async () => {
  await assert.rejects(checkAdmin(context, async () => new Response(JSON.stringify({ ...admin, user: { ...admin.user, id: 999 } }))), /Rejected/);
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
