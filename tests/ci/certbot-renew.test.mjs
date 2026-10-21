import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('renew wrapper distinguishes no renewal, success, hook failure and Certbot failure without stale markers', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'renew-fixture-'));
  try {
    const renewal = path.join(root, 'http01-renewal'); await mkdir(renewal);
    await mkdir(path.join(root, 'config/live/competition-main-20261021'), { recursive: true });
    const cert = path.join(root, 'config/live/competition-main-20261021/fullchain.pem');
    const fake = path.join(root, 'certbot');
    await writeFile(fake, `#!/bin/bash\nwhile (( $# )); do if [[ "$1" == --deploy-hook ]]; then hook=$2; shift; fi; shift; done\ncase "$FIXTURE_MODE" in\nnone) exit 0;;\nerror) exit 9;;\nchanged_no_hook) echo new >> "$FIXTURE_CERT";;\n*) echo new >> "$FIXTURE_CERT"; "$hook" || true;;\nesac\n`, { mode: 0o700 });
    const reload = path.join(root, 'reload');
    await writeFile(reload, '#!/bin/bash\n[[ "$FIXTURE_MODE" != hook_fail ]]\n', { mode: 0o700 });
    const script = (await readFile('deploy/ecs/certbot/renew.sh.in', 'utf8'))
      .replaceAll('/opt/competition-acme-20261021', root)
      .replace('@VERIFIED_CERTBOT_ABSOLUTE_PATH@', fake)
      .replace('/usr/sbin/nginx -t', '/bin/true')
      .replace('/usr/bin/systemctl reload nginx', reload);
    const file = path.join(root, 'renew.sh'); await writeFile(file, script);
    for (const [mode, status, message] of [['none', 0, 'RENEWAL_NOT_NEEDED'], ['success', 0, 'DEPLOY_SUCCEEDED'], ['hook_fail', 1, 'DEPLOY_FAILED'], ['error', 9, 'CERTBOT_FAILED'], ['changed_no_hook', 1, 'DEPLOY_FAILED']]) {
      await writeFile(cert, 'synthetic-public-certificate');
      await writeFile(path.join(renewal, 'deploy.ok'), 'stale');
      const result = spawnSync('/bin/bash', [file], { env: { PATH: process.env.PATH, FIXTURE_MODE: mode, FIXTURE_CERT: cert } });
      assert.equal(result.status, status, mode);
      assert.match(await readFile(path.join(renewal, 'last-renewal.log'), 'utf8'), new RegExp(message));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
