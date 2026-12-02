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
        payloadSha256: hash('synthetic-only'), lockSha256: 'c'.repeat(64), node: 'v22.23.5',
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

test('pair delivery uploads unchanged four files then plan, resumes without overwrite', () => fixture(async o => {
  const { uploadPair } = await import('./upload-pair.mjs');
  const { Readable } = await import('node:stream');
  o.requestId = 'd'.repeat(32); o.planPath = path.join(o.sqlDir, 'plan.json');
  await writeFile(o.planPath, JSON.stringify(await plan(o)));
  const remote = new Map(), puts = [];
  const client = {
    getStream: async key => { if (!remote.has(key)) throw Object.assign(new Error(), {code:'NoSuchKey',status:404}); return {stream:Readable.from(remote.get(key))}; },
    put: async (key, file, options) => { assert.equal(options.headers['x-oss-forbid-overwrite'], 'true'); assert.ok(!remote.has(key)); remote.set(key, await readFile(file)); puts.push(key); },
  };
  const result = await uploadPair(client, o);
  assert.equal(result.productionExecutionAllowed, false);
  assert.equal(result.releaseDigest, hash(await readFile(o.planPath)));
  assert.equal(puts.length, 5); assert.ok(puts[4].endsWith('/plan.json'));
  assert.deepEqual(await uploadPair(client, o), result); assert.equal(puts.length, 5);
  remote.set(puts[0], Buffer.from('different'));
  await assert.rejects(uploadPair(client, o), /ObjectTransferStopped/);
  assert.equal(puts.length, 5);
}));
test('pair delivery rejects a changed persisted plan before any upload', () => fixture(async o => {
  const { uploadPair } = await import('./upload-pair.mjs');
  o.requestId = 'd'.repeat(32); o.planPath = path.join(o.sqlDir, 'plan.json');
  await writeFile(o.planPath, JSON.stringify({...await plan(o), executionEnabled:true}));
  await assert.rejects(uploadPair({getStream:()=>assert.fail('network before validation')},o), /PairDeliveryRejected/);
}));
test('third payload failure stops before publishing plan', () => fixture(async o => {
  const { uploadPair } = await import('./upload-pair.mjs');
  const { Readable } = await import('node:stream');
  o.requestId = 'd'.repeat(32); o.planPath = path.join(o.sqlDir, 'plan.json');
  await writeFile(o.planPath, JSON.stringify(await plan(o)));
  const remote = new Map(), puts = [];
  const client = {
    getStream: async key => { if (!remote.has(key)) throw Object.assign(new Error(),{code:'NoSuchKey',status:404});return {stream:Readable.from(remote.get(key))}; },
    put: async (key, file) => { puts.push(key); if(puts.length===3)throw new Error('synthetic failure');remote.set(key,await readFile(file)); },
  };
  await assert.rejects(uploadPair(client,o), /ObjectTransferStopped/);
  assert.equal(puts.length,3); assert.ok(puts.every(key=>!key.endsWith('/plan.json')));
}));
