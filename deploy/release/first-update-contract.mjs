// Offline bindings for the EXISTING one-shot first-update executor, not a generic
// release installer. Do not execute the fixed helper for an arbitrary selected SHA.
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { migrations } from './release-plan.mjs';

export const FIRST_UPDATE = Object.freeze({
  accountId: '1908878677479450',
  target: 'i-f8zahg7wd8kz6t2rl25d',
  root: '/opt/competition-ops/first-update-20261021',
  evidence: '/opt/competition-staging/first-update-20261021',
  apiSha: '6b1b962458f9dfd2b845918d53fdb984651b7431',
  webSha: '23348060151996d10518de377c6b096daa006dad',
  apiPayload: '684aa9347439bf92dd8979b8393f64579336bb61161dab578f2046d79d197629',
  webPayload: '7690af85824bdefc643a86e7a59c2fec89fa696945aeabdd45073814b1d63ced',
  snapshotHelper: '/opt/competition-ops/snapshot-validation-20261021.cjs',
  snapshotHelperSha256: '379e1dd23a44071c17db7d7c0eced79661ff4c08bd425b635cce2f790a89f21c',
  sourceDeliveryComplete: true, // 4 executors located + SHA-verified on ECS 2026-10-23 (README「现场源码已核对」)
  productionEnabled: false,
});
export const FILE_PINS = Object.freeze(Object.fromEntries([
  ['switch-first-update.py', 19746, '08ea2a339d988a7496a43117473198138f34a8b9c0fececa1bc0875bb1b767f7'],
  ['production-incremental.cjs', 35388, '3a14c35382cbca1d8df22cdf133ce2a6bb9afc423a649e3d9352c01477df3b88'],
  ['verify-first-update.py', 7326, 'f4a2dbc107e09c5ead998b17b520c054179db1e8869d85f8adfb9274115b4c9c'],
  ['competition-api.service', 1728, '1556fe48c10fc805f9d99bd33c2c240cf4056c9123053a3bb61ea8340f979fbe'],
  ['competition-web.service', 1360, '2181deac58bc5c33738e37245d279ed45dc6f56c9df02486c7b9f339af9bacf9'],
  ['competition-maintenance.conf', 1641, '3cf9e7314ace2a0859e1bff4aa1c32c0d1b2195be5939650c3cd47103bc02df1'],
  ['0033_official_awards.sql', 11989, migrations[0][1]],
  ['0034_official_award_resolution.sql', 1021, migrations[1][1]],
].map(([name, bytes, sha256]) => [name, Object.freeze({ bytes, sha256 })])));

// Read-only source ingestion check; never imports or executes the supplied file.
// This is not a substitute for installation owner/mode/ancestor validation.
export async function verifyReceivedSource(directory, name) {
  const expected = FILE_PINS[name];
  if (!expected) throw new Error('UnknownSource');
  const h = await open(path.join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const s = await h.stat();
    if (!s.isFile() || s.nlink !== 1 || s.size !== expected.bytes) throw new Error('SourceBytesRejected');
    const bytes = await h.readFile();
    if (bytes.length !== expected.bytes || createHash('sha256').update(bytes).digest('hex') !== expected.sha256) throw new Error('SourceDigestRejected');
    return { name, ...expected, verified: true };
  } finally { await h.close(); }
}

export function validateFirstUpdatePlan(plan, target) {
  if (target !== FIRST_UPDATE.target || !Array.isArray(plan?.units) || plan.units.length !== 2 ||
    JSON.stringify(plan.migrations?.map(x => [x.name, x.sha256])) !== JSON.stringify(migrations)) throw new Error('FirstUpdateScopeRejected');
  for (const [unit, sha, companionSha, payload] of [
    ['api', FIRST_UPDATE.apiSha, FIRST_UPDATE.webSha, FIRST_UPDATE.apiPayload],
    ['web', FIRST_UPDATE.webSha, FIRST_UPDATE.apiSha, FIRST_UPDATE.webPayload],
  ]) {
    const entries = plan.units.filter(x => x.unit === unit);
    if (entries.length !== 1 || entries[0].sourceSha !== sha || entries[0].companionSha !== companionSha || entries[0].payload?.sha256 !== payload) throw new Error('FirstUpdatePairRejected');
  }
  return { fixedPair: true, reusableForFutureReleases: false, productionEnabled: false };
}
