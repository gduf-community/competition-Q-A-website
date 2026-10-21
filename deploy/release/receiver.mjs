// Fixed Cloud Assistant entrypoint. This revision is intentionally verification-only.
// Never execute a command or SQL supplied by a request; production activation is absent.
import { readFile, lstat } from 'node:fs/promises';
import { receiveQueue } from './receive-queue.mjs';
import { ossClient } from './transport.mjs';
const root = '/etc/competition-release';
async function privateFile(file, limit) {
  const s = await lstat(file);
  if (!s.isFile() || s.isSymbolicLink() || s.uid !== 0 || (s.mode & 0o077) !== 0 || s.size > limit) throw new Error();
  return readFile(file);
}
try {
  if (process.argv.length !== 2 || process.getuid?.() !== 0) throw new Error();
  const dir = await lstat(root);
  if (!dir.isDirectory() || dir.isSymbolicLink() || dir.uid !== 0 || (dir.mode & 0o077) !== 0) throw new Error();
  const policy = JSON.parse(await privateFile(root + '/policy.json', 16384));
  // Enabling this field cannot turn this revision into an activation program.
  if (policy.executionEnabled !== false || policy.snapshotGate !== 'blocked' || !policy.buildSourcePolicy) throw new Error();
  const response = await fetch('https://token.actions.githubusercontent.com/.well-known/jwks', {
    redirect: 'error', signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error();
  const body = await response.text(); if (body.length > 131072) throw new Error();
  const credentials = JSON.parse(await privateFile('/etc/competition/handoff/oss.json', 16384));
  if (credentials.S3_PROVIDER !== 'oss' || credentials.S3_BUCKET !== 'aicompetitions'
    || credentials.S3_REGION !== 'cn-guangzhou' || credentials.S3_ENDPOINT !== 'https://s3.oss-cn-guangzhou.aliyuncs.com'
    || typeof credentials.S3_ACCESS_KEY_ID !== 'string' || !credentials.S3_ACCESS_KEY_ID
    || typeof credentials.S3_SECRET_ACCESS_KEY !== 'string' || !credentials.S3_SECRET_ACCESS_KEY) throw new Error();
  const client = await ossClient({accessKeyId:credentials.S3_ACCESS_KEY_ID,accessKeySecret:credentials.S3_SECRET_ACCESS_KEY});
  const receipt = await receiveQueue({client,policy,jwks:JSON.parse(body),ledgerRoot:'/var/lib/competition-release'});
  console.log(JSON.stringify({ ...receipt,
    productionExecutionAllowed: false, status: 'blocked', gate: 'SnapshotOperationDenied' }));
  process.exitCode = 78;
} catch { console.error('ReleaseReceiverRejected'); process.exitCode = 1; }
