import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, lstat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const migrations = Object.freeze([
  ['0033_official_awards.sql', 'adf835481a129bc85f52f32b2ec58875db8d3190358774e64a1827a5db7a95d8'],
  ['0034_official_award_resolution.sql', '1087076e55ef0efa0d4077b3aee7dd7fcccd1a923f3dfcf2c764bd5a4c410b87'],
]);
const hex = (s, n) => typeof s === 'string' && new RegExp(`^[a-f0-9]{${n}}$`).test(s);
function requireThat(value, code) { if (!value) throw new Error(code); }
async function digest(file, max) {
  const stat = await lstat(file);
  requireThat(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= max, 'FileRejected');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return { sha256: hash.digest('hex'), bytes: stat.size };
}
export async function plan({ apiDir, webDir, apiSha, webSha, migrationSet, sqlDir }) {
  requireThat(hex(apiSha, 40) && hex(webSha, 40), 'InvalidSourceSha');
  requireThat(['none', 'awards-0033-0034'].includes(migrationSet), 'UnknownMigrationSet');
  const units = [];
  for (const [unit, dir, sha, companion, repository, server] of [
    ['api', apiDir, apiSha, webSha, 'gduf-community/competition-Q-A-website', 'build/api/server.js'],
    ['web', webDir, webSha, apiSha, 'gduf-community/ai-data-competitions-ui', 'server.js'],
  ]) {
    const manifestPath = path.join(dir, 'runtime-manifest.json');
    const manifestDigest = await digest(manifestPath, 16384);
    const m = JSON.parse(await readFile(manifestPath, 'utf8'));
    requireThat(m.version === 1 && m.unit === unit && m.repository === repository && m.server === server,
      'IdentityMismatch');
    requireThat(m.sha === sha && m.companionSha === companion, 'PairMismatch');
    requireThat(m.node === 'v22.23.3' && m.platform === 'linux' && m.arch === 'x64', 'RuntimeMismatch');
    requireThat(hex(m.lockSha256, 64) && hex(m.payloadSha256, 64), 'InvalidDigest');
    const payload = await digest(path.join(dir, 'runtime.tar.gz'), 100 * 1024 * 1024);
    requireThat(payload.sha256 === m.payloadSha256, 'PayloadMismatch');
    units.push({ unit, repository, sourceSha: sha, companionSha: companion, lockSha256: m.lockSha256,
      manifest: manifestDigest, payload });
  }
  requireThat(units.reduce((n, u) => n + u.payload.bytes + u.manifest.bytes, 0) <= 100 * 1024 * 1024, 'PairTooLarge');
  const selected = [];
  if (migrationSet !== 'none') {
    for (const [name, expected] of migrations) {
      const actual = await digest(path.join(sqlDir, name), 1024 * 1024);
      requireThat(actual.sha256 === expected, 'MigrationMismatch');
      selected.push({ name, ...actual });
    }
  }
  return {
    version: 1, purpose: 'competition-release-plan-only', units, migrations: selected,
    executionEnabled: false,
    integrity: 'Local payload hashes and reciprocal source identities verified; NOT a signature or trusted provenance.',
    gates: {
      reviewedSourceAndChecks: 'pending', trustedSignatureAndPrivateDelivery: 'pending',
      targetIdentityAndEffectiveLimits: 'pending', backupAndRestoreEvidence: 'pending',
      migrationReceiptAndDatabasePreconditions: 'pending', uploadDrainAndSwitch: 'pending',
      realApplicationFiveMinuteAcceptance: 'pending', rollbackEligibility: 'pending',
    },
    databasePolicy: 'Explicit ordered SQL only, no directory runner, no fabricated drizzle ledger; none does not assert schema compatibility.',
    rollbackPolicy: 'No automatic database restore or old Zeabur fallback after new writes.',
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    requireThat(args.length === 7, 'Usage');
    const [apiDir, webDir, apiSha, webSha, migrationSet, sqlDir, output] = args;
    const result = await plan({ apiDir, webDir, apiSha, webSha, migrationSet, sqlDir });
    await writeFile(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('ReleasePlanCreated executionEnabled=false');
  } catch { console.error('ReleasePlanRejected'); process.exitCode = 1; }
}
