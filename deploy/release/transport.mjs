import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
export const PREFIX = '_competition-releases/v1/';
export const BUCKET = 'aicompetitions';
async function json(response, max = 65536) {
  if (!response.ok) throw new Error('TransportRejected');
  const text = await response.text(); if (text.length > max) throw new Error('TransportRejected');
  return JSON.parse(text);
}
export async function oidc(audience, env = process.env, fetcher = fetch) {
  try {
    const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.actions.githubusercontent.com')
      || url.username || url.password || url.port || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) throw new Error();
    if (audience !== 'sts.aliyuncs.com' && !/^urn:competition-release:sha256:[a-f0-9]{64}$/.test(audience)) throw new Error();
    url.searchParams.set('audience', audience);
    const data = await json(await fetcher(url, { headers: { Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
      redirect: 'error', signal: AbortSignal.timeout(10000) }));
    if (typeof data.value !== 'string' || data.value.length > 32768 || data.value.split('.').length !== 3) throw new Error();
    return data.value;
  } catch { throw new Error('OidcUnavailable'); }
}
export async function sts(
  { providerArn, roleArn, token, runId, roleKind = 'upload' },
  fetcher = fetch
) {
  const diagnostic = { reason: 'InvalidParameters' };

  try {
    // 1. Validate OIDC provider and RAM role
    const provider =
      /^acs:ram::([0-9]+):oidc-provider\/[a-zA-Z0-9._-]+$/.exec(providerArn);

    if (!['upload', 'invoke'].includes(roleKind)) {
      throw new Error();
    }

    const role = new RegExp(
      '^acs:ram::([0-9]+):role/competition-release-' + roleKind + '$'
    ).exec(roleArn);

    if (
      !provider ||
      !role ||
      provider[1] !== role[1] ||
      !/^[1-9][0-9]*$/.test(runId) ||
      typeof token !== 'string' ||
      token.length === 0
    ) {
      throw new Error();
    }

    // 2. Construct Alibaba Cloud STS RPC request
    const timestamp = new Date()
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z');

    const signatureNonce = randomUUID();

    const body = new URLSearchParams({
      Action: 'AssumeRoleWithOIDC',
      Version: '2015-04-01',
      Format: 'JSON',

      // Required RPC common parameters
      Timestamp: timestamp,
      SignatureNonce: signatureNonce,

      // OIDC role assumption parameters
      RoleArn: roleArn,
      OIDCProviderArn: providerArn,
      OIDCToken: token,
      RoleSessionName: 'release-' + runId,
      DurationSeconds: '900'
    });

    // 3. Request temporary STS credentials
    diagnostic.reason = 'NetworkError';

    const response = await fetcher(
      'https://sts.aliyuncs.com/',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
      }
    );

    if (
      Number.isInteger(response.status) &&
      response.status >= 100 &&
      response.status <= 599
    ) {
      diagnostic.httpStatus = response.status;
    }

    // 4. Parse bounded response
    const text = await response.text();

    diagnostic.reason = 'InvalidResponse';

    if (text.length > 65536) {
      throw new Error();
    }

    const data = JSON.parse(text);

    if (
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data)
    ) {
      throw new Error();
    }

    // 5. Extract only safe diagnostic fields
    // Never log raw responses, tokens, keys or credentials.
    const secrets = [
      token,
      data.Credentials?.AccessKeyId,
      data.Credentials?.AccessKeySecret,
      data.Credentials?.SecurityToken
    ].filter(
      value => typeof value === 'string' && value.length > 0
    );

    const diagnosticFields = [
      [
        'Code',
        'stsCode',
        /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)*$/
      ],
      [
        'RequestId',
        'requestId',
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
      ]
    ];

    for (const [field, key, pattern] of diagnosticFields) {
      if (data[field] !== undefined) {
        const value = data[field];

        diagnostic[key] =
          typeof value === 'string' &&
          value.length <= 128 &&
          pattern.test(value) &&
          !secrets.some(secret => value.includes(secret))
            ? value
            : 'redacted';
      }
    }

    // 6. Reject STS API errors
    if (!response.ok || data.Code !== undefined) {
      diagnostic.reason = response.ok
        ? 'StsError'
        : 'HttpError';

      throw new Error();
    }

    // 7. Validate returned temporary credentials
    const credentials = data.Credentials;

    const requiredFields = [
      'AccessKeyId',
      'AccessKeySecret',
      'SecurityToken',
      'Expiration'
    ];

    if (
      !credentials ||
      !requiredFields.every(
        key =>
          typeof credentials[key] === 'string' &&
          credentials[key].length > 0
      ) ||
      !Number.isFinite(Date.parse(credentials.Expiration)) ||
      Date.parse(credentials.Expiration) <= Date.now() + 60000
    ) {
      throw new Error();
    }

    // 8. Return credentials for the existing OSS client
    return {
      accessKeyId: credentials.AccessKeyId,
      accessKeySecret: credentials.AccessKeySecret,
      stsToken: credentials.SecurityToken
    };

  } catch (error) {
    // 9. Classify timeouts without exposing sensitive data
    if (
      diagnostic.reason === 'NetworkError' &&
      (
        ['TimeoutError', 'AbortError'].includes(error?.name) ||
        [
          error?.code,
          error?.cause?.code
        ].some(code =>
          [
            'ETIMEDOUT',
            'UND_ERR_CONNECT_TIMEOUT',
            'UND_ERR_HEADERS_TIMEOUT',
            'UND_ERR_BODY_TIMEOUT'
          ].includes(code)
        )
      )
    ) {
      diagnostic.reason = 'Timeout';
    }

    console.error(
      'StsUnavailable:',
      JSON.stringify(diagnostic)
    );

    throw new Error('StsUnavailable');
  }
}
export async function ossClient(credentials) {
  // Official native SDK: STS token is an OSS stsToken, not an assumed S3 session-token contract.
  const { default: OSS } = await import('ali-oss');
  return new OSS({ ...credentials, region: 'oss-cn-guangzhou', endpoint: 'https://oss-cn-guangzhou.aliyuncs.com',
    bucket: BUCKET, secure: true, timeout: 120000, retryMax: 0 });
}
export function objectKey(requestId, name) {
  if (!/^[a-f0-9]{32}$/.test(requestId) || !/^(api|web)\/(runtime\.tar\.gz|runtime-manifest\.json)$|^(plan|source)\.json$|^source\.jwt$|^events\/[1-9][0-9]*\.(json|jwt)$/.test(name)) throw new Error('ObjectKeyRejected');
  return PREFIX + requestId + '/' + name;
}
async function streamDigest(stream, cap) {
  const h = createHash('sha256'); let bytes = 0;
  try {
    for await (const chunk of stream) { bytes += chunk.length; if (bytes > cap) throw new Error(); h.update(chunk); }
    return { bytes, sha256: h.digest('hex') };
  } finally { stream.destroy?.(); }
}
export async function putVerifiedFile(client, key, file, expected, cap = 100 * 1024 * 1024) {
  try {
    const match = /^_competition-releases\/v1\/([a-f0-9]{32})\/(.+)$/.exec(key);
    if (!match || objectKey(match[1], match[2]) !== key || !/^[a-f0-9]{64}$/.test(expected.sha256)
      || !Number.isSafeInteger(expected.bytes) || expected.bytes <= 0 || expected.bytes > cap) throw new Error();
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== expected.bytes) throw new Error();
    const local = await streamDigest(createReadStream(file), cap);
    if (local.sha256 !== expected.sha256) throw new Error();
    const read = async () => streamDigest((await client.getStream(key)).stream, expected.bytes);
    let existing;
    try { existing = await read(); } catch (e) { if (!(e.code === 'NoSuchKey' && e.status === 404)) throw e; }
    if (existing) {
      if (existing.sha256 !== expected.sha256 || existing.bytes !== expected.bytes) throw new Error();
      return { verified: true, created: false };
    }
    const md5 = createHash('md5'); for await (const chunk of createReadStream(file)) md5.update(chunk);
    await client.put(key, file, { headers: { 'x-oss-forbid-overwrite': 'true', 'Content-MD5': md5.digest('base64') } });
    const actual = await read();
    if (actual.sha256 !== expected.sha256 || actual.bytes !== expected.bytes) throw new Error();
    return { verified: true, created: true };
  } catch { throw new Error('ObjectTransferStopped'); }
}
