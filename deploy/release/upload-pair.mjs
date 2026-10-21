import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { plan } from './release-plan.mjs';
import { objectKey, putVerifiedFile } from './transport.mjs';
// Call only from a reviewed controller with an upload-only STS role. This never
// emits an approval, invokes Cloud Assistant, or enables production execution.
export async function uploadPair(client, options) {
  if (!/^[a-f0-9]{32}$/.test(options.requestId || '')) throw new Error('PairDeliveryRejected');
  const verified = await plan(options);
  const persisted = await readFile(options.planPath);
  if (persisted.length > 16384 || JSON.stringify(JSON.parse(persisted)) !== JSON.stringify(verified)) throw new Error('PairDeliveryRejected');
  // Reserve bounded room for source assertion plus three signed events (initiate/approve/revoke).
  const total = verified.units.reduce((n, u) => n + u.payload.bytes + u.manifest.bytes, 0);
  if (total + persisted.length + 4 * (16384 + 32768) > 100 * 1024 * 1024) throw new Error('PairDeliveryRejected');
  for (const unit of verified.units) {
    const dir = unit.unit === 'api' ? options.apiDir : options.webDir;
    for (const [name, expected] of [['runtime.tar.gz',unit.payload],['runtime-manifest.json',unit.manifest]]) {
      await putVerifiedFile(client, objectKey(options.requestId, unit.unit + '/' + name), path.join(dir,name),expected);
    }
  }
  // Publish the plan last; absence means the pair is not ready. Never reuse old digests.
  const digest = createHash('sha256').update(persisted).digest('hex');
  await putVerifiedFile(client,objectKey(options.requestId,'plan.json'),options.planPath,{bytes:persisted.length,sha256:digest},16384);
  return { requestId:options.requestId, releaseDigest:digest, pairDelivered:true, productionExecutionAllowed:false };
}
