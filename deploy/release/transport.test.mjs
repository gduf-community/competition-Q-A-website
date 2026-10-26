import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { inspect } from 'node:util';
import { oidc, sts, objectKey, putVerifiedFile } from './transport.mjs';

const env = {
  ACTIONS_ID_TOKEN_REQUEST_URL:
    'https://pipelines.actions.githubusercontent.com/test',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'synthetic-secret'
};

const stsInput = {
  providerArn: 'acs:ram::123:oidc-provider/github',
  roleArn: 'acs:ram::123:role/competition-release-upload',
  token: 'synthetic.jwt.token',
  runId: '10'
};

const credentials = {
  AccessKeyId: 'SyntheticAccessKeyId',
  AccessKeySecret: 'SyntheticAccessKeySecret',
  SecurityToken: 'SyntheticSecurityToken',
  Expiration: new Date(Date.now() + 900000).toISOString()
};

const requestId = '12345678-ABCD-1234-abcd-1234567890AB';

test('OIDC fixed HTTPS endpoint and audience, secret not in URL', async () => {
  const value = await oidc('sts.aliyuncs.com', env, async (u, o) => {
    assert.equal(
      u.searchParams.get('audience'),
      'sts.aliyuncs.com'
    );

    assert.ok(!String(u).includes('synthetic-secret'));
    assert.equal(o.redirect, 'error');

    return new Response(JSON.stringify({ value: 'a.b.c' }));
  });

  assert.equal(value, 'a.b.c');
});

test('OIDC untrusted host and failures are redacted', async () => {
  await assert.rejects(
    oidc(
      'sts.aliyuncs.com',
      {
        ...env,
        ACTIONS_ID_TOKEN_REQUEST_URL: 'https://attacker.example/'
      },
      () => {
        throw 0;
      }
    ),
    /OidcUnavailable/
  );

  await assert.rejects(
    oidc(
      'sts.aliyuncs.com',
      env,
      async () => new Response('synthetic-secret', { status: 403 })
    ),
    e => e.message === 'OidcUnavailable'
  );
});

test('STS constrained roles succeed without logging credentials', async t => {
  const log = t.mock.method(console, 'error', () => {});
  const nonces = new Set();

  function validateRequest(u, o, expectedRole) {
    assert.equal(u, 'https://sts.aliyuncs.com/');
    assert.equal(o.method, 'POST');

    assert.equal(
      o.headers['Content-Type'],
      'application/x-www-form-urlencoded'
    );

    assert.equal(o.body.get('Action'), 'AssumeRoleWithOIDC');
    assert.equal(o.body.get('Version'), '2015-04-01');
    assert.equal(o.body.get('Format'), 'JSON');

    assert.equal(o.body.get('OIDCToken'), stsInput.token);
    assert.equal(o.body.get('OIDCProviderArn'), stsInput.providerArn);
    assert.equal(o.body.get('RoleArn'), expectedRole);

    assert.equal(
      o.body.get('RoleSessionName'),
      'release-' + stsInput.runId
    );

    assert.equal(o.body.get('DurationSeconds'), '900');
    assert.equal(o.body.has('AccessKeyId'), false);

    // Timestamp must use UTC ISO 8601 without milliseconds.
    const timestamp = o.body.get('Timestamp');

    assert.match(
      timestamp,
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/
    );

    assert.ok(
      Number.isFinite(Date.parse(timestamp)),
      'Timestamp must be parseable'
    );

    assert.ok(
      Math.abs(Date.now() - Date.parse(timestamp)) < 60000,
      'Timestamp must be recent'
    );

    // SignatureNonce must be a fresh UUID v4.
    const nonce = o.body.get('SignatureNonce');

    assert.match(
      nonce,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );

    assert.ok(
      !nonces.has(nonce),
      'SignatureNonce must be unique'
    );

    nonces.add(nonce);

    assert.equal(o.redirect, 'error');
    assert.ok(o.signal instanceof AbortSignal);
  }

  // Upload role.
  const c = await sts(stsInput, async (u, o) => {
    validateRequest(u, o, stsInput.roleArn);

    return new Response(
      JSON.stringify({ Credentials: credentials })
    );
  });

  assert.deepEqual(c, {
    accessKeyId: credentials.AccessKeyId,
    accessKeySecret: credentials.AccessKeySecret,
    stsToken: credentials.SecurityToken
  });

  // Invoke role.
  const invokeRoleArn =
    'acs:ram::123:role/competition-release-invoke';

  const invoked = await sts(
    {
      ...stsInput,
      roleArn: invokeRoleArn,
      roleKind: 'invoke'
    },
    async (u, o) => {
      validateRequest(u, o, invokeRoleArn);

      return new Response(
        JSON.stringify({ Credentials: credentials })
      );
    }
  );

  assert.deepEqual(invoked, c);
  assert.equal(nonces.size, 2);

  // Successful requests must not log credentials.
  assert.equal(log.mock.callCount(), 0);
});

test('STS invalid parameters fail before making a request', async t => {
  const log = t.mock.method(console, 'error', () => {});

  const invalidInputs = [
    { roleArn: 'acs:ram::123:role/admin' },
    { providerArn: 'acs:ram::456:oidc-provider/github' },
    { roleKind: 'admin' },
    { runId: '0' },
    { token: '' }
  ];

  for (const invalid of invalidInputs) {
    let calls = 0;

    await assert.rejects(
      sts(
        { ...stsInput, ...invalid },
        async () => {
          calls++;
          throw new Error('synthetic-secret');
        }
      ),
      { message: 'StsUnavailable' }
    );

    assert.equal(calls, 0);

    assert.deepEqual(
      log.mock.calls.at(-1).arguments,
      [
        'StsUnavailable:',
        '{"reason":"InvalidParameters"}'
      ]
    );
  }
});

test('STS HTTP failures log only status, error code and Alibaba request ID', async t => {
  const log = t.mock.method(console, 'error', () => {});

  const cases = [
    [400, 'InvalidParameter.OIDCProviderArn'],
    [403, 'Forbidden.RAM'],
    [500, 'InternalError']
  ];

  for (const [status, Code] of cases) {
    await assert.rejects(
      sts(
        stsInput,
        async () =>
          new Response(
            JSON.stringify({
              Code,
              RequestId: requestId,
              Message: stsInput.token,
              Credentials: credentials
            }),
            { status }
          )
      ),
      error => {
        assert.equal(error.message, 'StsUnavailable');
        assert.equal(error.cause, undefined);
        return true;
      }
    );

    assert.deepEqual(
      log.mock.calls.at(-1).arguments,
      [
        'StsUnavailable:',
        JSON.stringify({
          reason: 'HttpError',
          httpStatus: status,
          stsCode: Code,
          requestId
        })
      ]
    );
  }

  await assert.rejects(
    sts(
      stsInput,
      async () =>
        new Response(
          JSON.stringify({
            Code: 'InvalidIdentityToken',
            RequestId: requestId
          })
        )
    ),
    { message: 'StsUnavailable' }
  );

  assert.deepEqual(
    log.mock.calls.at(-1).arguments,
    [
      'StsUnavailable:',
      JSON.stringify({
        reason: 'StsError',
        httpStatus: 200,
        stsCode: 'InvalidIdentityToken',
        requestId
      })
    ]
  );

  const output = inspect(
    log.mock.calls.map(call => call.arguments)
  );

  assert.ok(!output.includes(stsInput.token));

  for (const key of [
    'AccessKeyId',
    'AccessKeySecret',
    'SecurityToken'
  ]) {
    assert.ok(!output.includes(credentials[key]));
  }
});

test('STS malformed or oversized responses and invalid credentials have safe diagnostics', async t => {
  const log = t.mock.method(console, 'error', () => {});

  const bodies = [
    'synthetic-secret',
    '{"Credentials":',
    'null',
    '[]',
    '{}',

    JSON.stringify({
      Credentials: {
        ...credentials,
        AccessKeySecret: 123
      }
    }),

    JSON.stringify({
      Credentials: {
        ...credentials,
        Expiration: 'invalid'
      }
    }),

    JSON.stringify({
      Credentials: {
        ...credentials,
        Expiration: new Date(0).toISOString()
      }
    }),

    JSON.stringify({
      Credentials: credentials
    }) + ' '.repeat(65536)
  ];

  for (const body of bodies) {
    await assert.rejects(
      sts(
        stsInput,
        async () => new Response(body)
      ),
      { message: 'StsUnavailable' }
    );

    assert.deepEqual(
      log.mock.calls.at(-1).arguments,
      [
        'StsUnavailable:',
        '{"reason":"InvalidResponse","httpStatus":200}'
      ]
    );
  }

  await assert.rejects(
    sts(
      stsInput,
      async () =>
        new Response(
          'synthetic-secret',
          { status: 502 }
        )
    ),
    { message: 'StsUnavailable' }
  );

  assert.deepEqual(
    log.mock.calls.at(-1).arguments,
    [
      'StsUnavailable:',
      '{"reason":"InvalidResponse","httpStatus":502}'
    ]
  );
});

test('STS request and response-body timeouts are distinct from other network failures', async t => {
  const log = t.mock.method(console, 'error', () => {});

  const failures = [
    new DOMException('synthetic-secret', 'TimeoutError'),
    new DOMException('synthetic-secret', 'AbortError'),

    Object.assign(
      new Error('synthetic-secret'),
      { code: 'ETIMEDOUT' }
    ),

    new TypeError(
      'synthetic-secret',
      {
        cause: {
          code: 'UND_ERR_CONNECT_TIMEOUT',
          message: stsInput.token
        }
      }
    ),

    Object.assign(
      new Error('synthetic-secret'),
      { code: 'UND_ERR_HEADERS_TIMEOUT' }
    ),

    Object.assign(
      new Error('synthetic-secret'),
      { code: 'UND_ERR_BODY_TIMEOUT' }
    )
  ];

  for (const failure of failures) {
    for (const phase of ['request', 'body']) {
      await assert.rejects(
        sts(stsInput, async () => {
          if (phase === 'request') {
            throw failure;
          }

          return {
            status: 200,
            text: async () => {
              throw failure;
            }
          };
        }),
        error => {
          assert.equal(error.message, 'StsUnavailable');
          assert.equal(error.cause, undefined);
          return true;
        }
      );

      assert.deepEqual(
        log.mock.calls.at(-1).arguments,
        [
          'StsUnavailable:',
          JSON.stringify({
            reason: 'Timeout',
            ...(phase === 'body'
              ? { httpStatus: 200 }
              : {})
          })
        ]
      );
    }
  }

  await assert.rejects(
    sts(
      stsInput,
      async () => {
        throw new TypeError(
          'synthetic-secret',
          {
            cause: new Error(stsInput.token)
          }
        );
      }
    ),
    { message: 'StsUnavailable' }
  );

  assert.deepEqual(
    log.mock.calls.at(-1).arguments,
    [
      'StsUnavailable:',
      '{"reason":"NetworkError"}'
    ]
  );
});

test('STS diagnostic fields reject log injection, oversized values and echoed secrets', async t => {
  const log = t.mock.method(console, 'error', () => {});

  const fields = [
    {
      Code: 'Forbidden\n::error::synthetic-secret',
      RequestId: 'synthetic-secret'
    },
    {
      Code: 'A'.repeat(129),
      RequestId: 'A'.repeat(129)
    },
    {
      Code: { secret: stsInput.token },
      RequestId: [requestId]
    },
    {
      Code: stsInput.token,
      RequestId: stsInput.token
    }
  ];

  for (const key of [
    'AccessKeyId',
    'AccessKeySecret',
    'SecurityToken'
  ]) {
    fields.push({
      Code: credentials[key],
      RequestId: credentials[key]
    });
  }

  for (const field of fields) {
    await assert.rejects(
      sts(
        stsInput,
        async () =>
          new Response(
            JSON.stringify({
              ...field,
              Message: 'synthetic-secret',
              Credentials: credentials
            }),
            { status: 403 }
          )
      ),
      { message: 'StsUnavailable' }
    );

    assert.deepEqual(
      log.mock.calls.at(-1).arguments,
      [
        'StsUnavailable:',
        '{"reason":"HttpError","httpStatus":403,"stsCode":"redacted","requestId":"redacted"}'
      ]
    );
  }

  await assert.rejects(
    sts(
      stsInput,
      async () =>
        new Response(
          JSON.stringify({
            Code: 'Forbidden',
            RequestId: requestId,
            Credentials: {
              ...credentials,
              SecurityToken: requestId
            }
          }),
          { status: 403 }
        )
    ),
    { message: 'StsUnavailable' }
  );

  assert.deepEqual(
    log.mock.calls.at(-1).arguments,
    [
      'StsUnavailable:',
      '{"reason":"HttpError","httpStatus":403,"stsCode":"Forbidden","requestId":"redacted"}'
    ]
  );
});

test('object key whitelist rejects paths and unknown files', () => {
  assert.ok(
    objectKey(
      'a'.repeat(32),
      'api/runtime.tar.gz'
    ).startsWith('_competition-releases/v1/')
  );

  for (const name of [
    '../secret',
    'api/.env',
    'events/x.json',
    'plan.json/evil'
  ]) {
    assert.throws(
      () => objectKey('a'.repeat(32), name)
    );
  }
});

test('OSS exact readback, forbid-overwrite, existing mismatch, uncertain put has no retry', async () => {
  const dir = await mkdtemp(
    path.join(tmpdir(), 'release-transfer-')
  );

  try {
    const file = path.join(dir, 'synthetic');
    const body = Buffer.from('synthetic-only');

    await writeFile(file, body);

    const expected = {
      bytes: body.length,
      sha256: createHash('sha256')
        .update(body)
        .digest('hex')
    };

    let remote = null;
    let puts = 0;
    let failPut = false;

    const client = {
      getStream: async () => {
        if (!remote) {
          throw Object.assign(
            new Error(),
            {
              code: 'NoSuchKey',
              status: 404
            }
          );
        }

        return {
          stream: Readable.from(remote)
        };
      },

      put: async (k, f, o) => {
        puts++;

        assert.equal(
          o.headers['x-oss-forbid-overwrite'],
          'true'
        );

        assert.equal(
          o.headers['Content-MD5'],
          createHash('md5')
            .update(body)
            .digest('base64')
        );

        remote = await readFile(f);

        if (failPut) {
          throw new Error('synthetic-secret');
        }
      }
    };

    const key = objectKey(
      'a'.repeat(32),
      'api/runtime.tar.gz'
    );

    assert.equal(
      (await putVerifiedFile(
        client,
        key,
        file,
        expected
      )).created,
      true
    );

    assert.equal(
      (await putVerifiedFile(
        client,
        key,
        file,
        expected
      )).created,
      false
    );

    assert.equal(puts, 1);

    remote = Buffer.from('different');

    await assert.rejects(
      putVerifiedFile(
        client,
        key,
        file,
        expected
      ),
      /Stopped/
    );

    assert.equal(puts, 1);

    remote = null;
    failPut = true;

    await assert.rejects(
      putVerifiedFile(
        client,
        key,
        file,
        expected
      ),
      e => e.message === 'ObjectTransferStopped'
    );

    assert.equal(puts, 2);

    assert.equal(
      (await putVerifiedFile(
        client,
        key,
        file,
        expected
      )).created,
      false
    );

    assert.equal(puts, 2);

  } finally {
    await rm(dir, {
      recursive: true,
      force: true
    });
  }
});
