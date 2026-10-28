import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FIRST_UPDATE, FILE_PINS, verifyReceivedSource, validateFirstUpdatePlan } from './first-update-contract.mjs';
import { migrations } from './release-plan.mjs';
const plan = { units: [
  { unit: 'api', sourceSha: FIRST_UPDATE.apiSha, companionSha: FIRST_UPDATE.webSha, payload: { sha256: FIRST_UPDATE.apiPayload } },
  { unit: 'web', sourceSha: FIRST_UPDATE.webSha, companionSha: FIRST_UPDATE.apiSha, payload: { sha256: FIRST_UPDATE.webPayload } },
], migrations: migrations.map(([name, sha256]) => ({ name, sha256 })) };
test('only exact one-shot pair and SQL list may bind existing helper', () => {
  assert.equal(validateFirstUpdatePlan(plan, FIRST_UPDATE.target).productionEnabled, false);
  for (const change of [p => { p.units[0].sourceSha = 'a'.repeat(40); }, p => { p.units[0].payload.sha256 = 'a'.repeat(64); }, p => { p.migrations = []; }, p => { p.units[1] = p.units[0]; }]) {
    const p = structuredClone(plan); change(p); assert.throws(() => validateFirstUpdatePlan(p, FIRST_UPDATE.target));
  }
  assert.throws(() => validateFirstUpdatePlan(plan, 'i-another'));
});
test('actual reviewed SQL bytes and SHA match parent pins without execution', async () => {
  for (const [name] of migrations) assert.equal((await verifyReceivedSource('src/lib/db/migrations', name)).verified, true);
});
test('truncated, same-size altered and linked source cannot be marked verified', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'source-ingestion-'));
  const name = 'production-incremental.cjs';
  try {
    await writeFile(path.join(dir, name), 'truncated'); await assert.rejects(verifyReceivedSource(dir, name), /BytesRejected/);
    await writeFile(path.join(dir, name), 'x'.repeat(FILE_PINS[name].bytes)); await assert.rejects(verifyReceivedSource(dir, name), /DigestRejected/);
    await rm(path.join(dir, name)); await symlink('/nonexistent', path.join(dir, name)); await assert.rejects(verifyReceivedSource(dir, name));
    await assert.rejects(verifyReceivedSource(dir, '../unexpected'), /UnknownSource/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
