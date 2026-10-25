import { randomBytes, createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkAdmin } from './admin-gate.mjs';
import { oidc, sts, ossClient, objectKey, putVerifiedFile } from './transport.mjs';
let dir;
try {
  // This switch permits ONLY private event delivery, never production execution.
  if (process.env.RELEASE_TRANSPORT_ENABLED !== 'true') throw new Error();
  const admin = await checkAdmin(process.env);
  const e = process.env;
  const now = Math.floor(Date.now() / 1000);
  if (!['initiate','approve','revoke'].includes(e.RELEASE_OPERATION)
    || !/^[a-f0-9]{32}$/.test(e.RELEASE_REQUEST_ID || '') || !/^[a-f0-9]{64}$/.test(e.RELEASE_DIGEST || '')
    || !/^i-[a-zA-Z0-9]+$/.test(e.RELEASE_TARGET || '')
    || !/^[0-9]{10}$/.test(e.RELEASE_REQUEST_EXPIRES || '')) throw new Error();
  const expiry = Number(e.RELEASE_REQUEST_EXPIRES);
  if (expiry <= now || expiry > now + 900) throw new Error();
  const credentials = await sts({ token: await oidc('sts.aliyuncs.com'),
    providerArn: e.RELEASE_OIDC_PROVIDER_ARN, roleArn: e.RELEASE_UPLOAD_ROLE_ARN, runId: admin.runId });
  const client = await ossClient(credentials);
  // Recheck live admin after STS and immediately before obtaining the signed assertion.
  await checkAdmin(process.env);
  const manifest = Buffer.from(JSON.stringify({ version: 2, operation: e.RELEASE_OPERATION,
    requestId: e.RELEASE_REQUEST_ID, releaseDigest: e.RELEASE_DIGEST, target: e.RELEASE_TARGET,
    actorId: admin.actorId, runId: admin.runId, nonce: randomBytes(16).toString('hex'),
    expiresAt: now + 120, requestExpiresAt: expiry }));
  const jwt = Buffer.from(await oidc('urn:competition-release:sha256:' + createHash('sha256').update(manifest).digest('hex')));
  dir = await mkdtemp(path.join(tmpdir(), 'competition-release-event-'));
  for (const [extension, bytes] of [['json', manifest], ['jwt', jwt]]) {
    const file = path.join(dir, 'event.' + extension);
    await writeFile(file, bytes, { mode: 0o600, flag: 'wx' });
    await putVerifiedFile(client, objectKey(e.RELEASE_REQUEST_ID, `events/${admin.runId}.${extension}`), file,
      { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }, 32768);
  }
  console.log('ApprovalEventDelivered productionExecutionAllowed=false');
} catch { console.error('ApprovalEventDeliveryStopped'); process.exitCode = 1; }
finally { if (dir) await rm(dir, { recursive: true, force: true }); }
