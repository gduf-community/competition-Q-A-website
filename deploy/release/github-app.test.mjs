import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { generateAppJwt, getInstallationToken } from './github-app.mjs';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const env = { RELEASE_ADMIN_APP_ID: '5464547', RELEASE_ADMIN_APP_PRIVATE_KEY: pem, RELEASE_ADMIN_INSTALLATION_ID: '12345678' };

test('generated App JWT is RS256-signed and carries the fixed issuer', () => {
  const jwt = generateAppJwt('5464547', pem);
  const [h, p, s] = jwt.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url'));
  const payload = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(header.alg, 'RS256');
  assert.equal(header.typ, 'JWT');
  assert.equal(payload.iss, '5464547');
  assert.ok(payload.exp > payload.iat);
  assert.ok(verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, 'base64url')));
});

test('malformed App identity is rejected before any network call', () => {
  assert.throws(() => generateAppJwt('abc', pem), /AppIdentityRejected/);
  assert.throws(() => generateAppJwt('5464547', 'not-a-pem'), /AppIdentityRejected/);
});

test('installation token is returned from a valid 201 response', async () => {
  const token = await getInstallationToken(env, async (url, options) => {
    assert.equal(url, 'https://api.github.com/app/installations/12345678/access_tokens');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    return new Response(JSON.stringify({ token: 'synthetic-installation-token' }), { status: 201 });
  });
  assert.equal(token, 'synthetic-installation-token');
});

test('installation token exchange rejects non-201 or missing token', async () => {
  await assert.rejects(getInstallationToken(env, async () => new Response('', { status: 401 })), /InstallationTokenRejected/);
  await assert.rejects(getInstallationToken(env, async () => new Response('{}', { status: 201 })), /InstallationTokenRejected/);
});

test('missing installation id fails before network', async () => {
  await assert.rejects(
    getInstallationToken({ RELEASE_ADMIN_APP_ID: '5464547', RELEASE_ADMIN_APP_PRIVATE_KEY: pem }, async () => { throw new Error('MustNotFetch'); }),
    /InstallationTokenUnavailable/,
  );
});
