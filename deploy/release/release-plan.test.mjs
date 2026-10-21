import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { plan } from './release-plan.mjs';
const hash = s => createHash('sha256').update(s).digest('hex');
async function fixture(fn) {
  const root = await mkdtemp(path.join(tmpdir(), 'release-plan-test-'));
  const opts = { apiDir: path.join(root, 'api'), webDir: path.join(root, 'web'), apiSha: 'a'.repeat(40), webSha: 'b'.repeat(40), migrationSet: 'none', sqlDir: root };
  try {
    for (const unit of ['api', 'web']) {
      const dir = opts[unit + 'Dir']; await mkdir(dir);
      await writeFile(path.join(dir, 'runtime.tar.gz'), 'synthetic-only');
      await writeFile(path.join(dir, 'runtime-manifest.json'), JSON.stringify({ version: 1, unit,
        repository: 'gduf-community/' + (unit === 'api' ? 'competition-Q-A-website' : 'ai-data-competitions-ui'),
        sha: opts[unit + 'Sha'], companionSha: opts[(unit === 'api' ? 'web' : 'api') + 'Sha'],
        payloadSha256: hash('synthetic-only'), lockSha256: 'c'.repeat(64), node: 'v22.23.3',
        platform: 'linux', arch: 'x64', server: unit === 'api' ? 'build/api/server.js' : 'server.js' }));
    }
    await fn(opts);
  } finally { await rm(root, { recursive: true, force: true }); }
}
test('valid synthetic pair yields planning-only pending gates', () => fixture(async o => {
  const p = await plan(o); assert.equal(p.executionEnabled, false);
  assert.ok(Object.values(p.gates).every(x => x === 'pending'));
  assert.deepEqual(p, await plan(o));
}));
for (const [name, modify, error] of [
  ['branch name rejected', async o => { o.apiSha = 'main'; }, /InvalidSourceSha/],
  ['unlisted SQL selection rejected', async o => { o.migrationSet = '../all'; }, /UnknownMigrationSet/],
  ['payload modification rejected', async o => { await writeFile(path.join(o.apiDir, 'runtime.tar.gz'), 'tampered'); }, /PayloadMismatch/],
  ['payload symlink rejected', async o => { const f = path.join(o.apiDir, 'runtime.tar.gz'); await rm(f); await symlink(path.join(o.webDir, 'runtime.tar.gz'), f); }, /FileRejected/],
  ['wrong companion rejected', async o => { const f = path.join(o.apiDir, 'runtime-manifest.json'); const m = JSON.parse(await readFile(f)); m.companionSha = 'd'.repeat(40); await writeFile(f, JSON.stringify(m)); }, /PairMismatch/],
  ['modified migration rejected', async o => { o.migrationSet = 'awards-0033-0034'; await writeFile(path.join(o.sqlDir, '0033_official_awards.sql'), 'select 1;'); }, /MigrationMismatch/],
  ['oversized payload rejected', async o => { const { truncate } = await import('node:fs/promises'); await truncate(path.join(o.apiDir, 'runtime.tar.gz'), 100 * 1024 * 1024 + 1); }, /FileRejected/],
]) test(name, () => fixture(async o => { await modify(o); await assert.rejects(plan(o), error); }));
test('CLI refuses existing output and does not leak malformed manifest content', () => fixture(async o => {
  const output = path.join(o.sqlDir, 'result.json');
  const args = [fileURLToPath(new URL('./release-plan.mjs', import.meta.url)), o.apiDir, o.webDir,
    o.apiSha, o.webSha, 'none', o.sqlDir, output];
  await writeFile(output, 'keep-original');
  let r = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(r.status, 1); assert.equal(await readFile(output, 'utf8'), 'keep-original');
  await writeFile(path.join(o.apiDir, 'runtime-manifest.json'), 'SYNTHETIC-SECRET-DO-NOT-LOG');
  r = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(r.status, 1); assert.equal(r.stderr.trim(), 'ReleasePlanRejected');
  assert.equal(r.stdout, '');
}));
