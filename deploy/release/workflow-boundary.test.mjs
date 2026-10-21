import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const workflow = await readFile(new URL('../../.github/workflows/release-deploy.yml', import.meta.url), 'utf8');
test('only explicit manual release entrypoint, no automatic production event or build cloud permission', () => {
  assert.match(workflow, /^name: Release \/ Deploy$/m);
  assert.match(workflow, /^  workflow_dispatch:/m);
  assert.doesNotMatch(workflow, /^  (push|pull_request|workflow_run|schedule):/m);
  const build = workflow.split('  build-plan:')[1].split('  release-summary:')[0];
  assert.doesNotMatch(build, /^\s+id-token:\s*write/m);
  assert.match(workflow, /release-event.yml@f8763e152c7eeaa3f8484bec7aa93d2b1c6c31d8/);
  assert.match(workflow, /Production blocked:[\s\S]*?exit 78/);
});
test('partial job rerun cannot reuse an ancestor authorization to build', () => {
  const build = workflow.split('\n  build-plan:\n')[1]?.split('\n  release-summary:\n')[0];
  assert.ok(build);
  const ownGate = build.indexOf('run: node controller/deploy/release/admin-gate.mjs');
  assert.ok(ownGate >= 0);
  assert.ok(ownGate < build.indexOf('ref: ${{ inputs.api_sha }}'));
  assert.ok(ownGate < build.indexOf('run: node api/scripts/release-ecs.mjs'));
  assert.match(build, /GITHUB_TRIGGERING_ACTOR: \$\{\{ github.triggering_actor \}\}/);
});
