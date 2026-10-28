import { createSign } from 'node:crypto';

const INSTALLATION_ENDPOINT = 'https://api.github.com/app/installations';

function encode(input) {
  return Buffer.from(input).toString('base64url');
}

// RS256 JWT for the GitHub App identity. Expires within GitHub's 10-minute ceiling;
// never stored, only presented to the installation access-token endpoint.
export function generateAppJwt(appId, privateKeyPem) {
  if (!/^[1-9][0-9]*$/.test(appId || '')) throw new Error('AppIdentityRejected');
  if (typeof privateKeyPem !== 'string' || !/-----BEGIN (RSA )?PRIVATE KEY-----/.test(privateKeyPem)) {
    throw new Error('AppIdentityRejected');
  }
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = { iat: now - 60, exp: now + 600, iss: appId };
  const signingInput = `${encode(JSON.stringify(header))}.${encode(JSON.stringify(payload))}`;
  const signature = createSign('RSA-SHA256').update(signingInput).sign(privateKeyPem, 'base64url');
  return `${signingInput}.${signature}`;
}

// Exchanges the App JWT for a short-lived installation token that can read both
// repositories' metadata (collaborator permission + commit ancestry) cross-repo.
export async function getInstallationToken(env, fetcher = fetch) {
  const appId = env.RELEASE_ADMIN_APP_ID;
  const privateKey = env.RELEASE_ADMIN_APP_PRIVATE_KEY;
  const installationId = env.RELEASE_ADMIN_INSTALLATION_ID;
  if (!/^[1-9][0-9]*$/.test(installationId || '')) throw new Error('InstallationTokenUnavailable');
  const jwt = generateAppJwt(appId, privateKey);
  try {
    const response = await fetcher(`${INSTALLATION_ENDPOINT}/${installationId}/access_tokens`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (response.status !== 201) throw new Error();
    const text = await response.text();
    if (text.length > 32768) throw new Error();
    const data = JSON.parse(text);
    if (typeof data.token !== 'string' || !data.token) throw new Error();
    return data.token;
  } catch {
    throw new Error('InstallationTokenRejected');
  }
}
