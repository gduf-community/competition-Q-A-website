import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';

const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const web = process.env.TEST_WEB_DIRECTORY;
const executable = process.env.TEST_BROWSER_EXECUTABLE;
const invalid = 'Set explicit loopback *_test TEST_DATABASE_URL, absolute TEST_WEB_DIRECTORY and TEST_BROWSER_EXECUTABLE.';
let databaseUrl;
try { databaseUrl = new URL(process.env.TEST_DATABASE_URL ?? ''); } catch { throw new Error(invalid); }
if (!web || !path.isAbsolute(web) || !executable || !path.isAbsolute(executable) ||
    !['postgres:', 'postgresql:'].includes(databaseUrl.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(databaseUrl.hostname) ||
    !/^\/[a-z0-9_]+_test$/.test(databaseUrl.pathname) || databaseUrl.search) throw new Error(invalid);
const port = Number(process.env.TEST_HTTP_PORT ?? 55451);
if (!Number.isInteger(port) || port < 1024 || port > 64990) throw new Error('Invalid loopback test port.');
const git = (directory, ...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
if (git(api, 'status', '--porcelain') || git(web, 'status', '--porcelain')) throw new Error('Commit both clean checkouts before browser verification.');
const apiSha = git(api, 'rev-parse', 'HEAD'), webSha = git(web, 'rev-parse', 'HEAD');
const apiBuildId = (await readFile(path.join(api, 'build/api/.next/BUILD_ID'), 'utf8')).trim();
const webBuildId = (await readFile(path.join(web, '.next/BUILD_ID'), 'utf8')).trim();
const output = path.join(api, '.verification', 'asset-cache-browser', randomUUID());
const requireWeb = createRequire(path.join(web, 'package.json'));
const requireApi = createRequire(path.join(api, 'package.json'));
const { chromium } = requireWeb('playwright-core');
const { Pool } = requireApi('pg');
await mkdir(output, { recursive: true });
const fixture = path.join(output, 'fixture.json'), done = path.join(output, 'done');
const origin = `http://127.0.0.1:${port + 1}`;
const child = spawn(process.execPath, ['--import', 'tsx', '--test', '--test-name-pattern', '^public image DTOs normalize legacy origins, serve source bytes and reject stale versions$', 'tests/runtime/security-http.test.ts'], {
  cwd: api, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, TEST_DATABASE_URL: databaseUrl.toString(), TEST_WEB_DIRECTORY: web,
    TEST_HTTP_PORT: String(port), TEST_BROWSER_DONE_FILE: done, TEST_BROWSER_FIXTURE_FILE: fixture },
});
let log = '', browser, pool;
child.stdout.on('data', chunk => { log += chunk; }); child.stderr.on('data', chunk => { log += chunk; });
const exited = new Promise(resolve => { child.once('error', error => resolve({ error: String(error) })); child.once('exit', code => resolve({ code })); });
const results = [];
const header = (headers, name) => Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1] ?? null;
try {
  let data;
  for (let i = 0; i < 1200; i++) {
    if (child.exitCode !== null) throw new Error('HTTP fixture exited before the browser check');
    try { data = JSON.parse(await readFile(fixture, 'utf8')); break; } catch { await delay(100); }
  }
  assert.ok(data, 'The paired HTTP fixture must actually finish');
  assert.match(data.databaseName, /^http_[a-f0-9]+_test$/);
  browser = await chromium.launch({ headless: true, executablePath: executable });
  const loginContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const login = await loginContext.newPage(); login.setDefaultTimeout(20000);
  await login.goto(origin + '/sign-in');
  await login.getByLabel('邮箱', { exact: true }).fill('browser-admin@example.invalid');
  await login.locator('input[name="password"]').fill('synthetic-browser-password-99');
  await login.getByRole('button', { name: '登录', exact: true }).click();
  await login.waitForURL(url => !url.pathname.includes('sign-in'));
  const authenticated = await loginContext.storageState();
  await loginContext.close();
  console.log('Paired fixture and real synthetic browser login are ready');
  let lastContext, lastPage;
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    for (const loggedIn of [false, true]) {
      for (let repeat = 0; repeat < 5; repeat++) {
        const context = await browser.newContext({ viewport, deviceScaleFactor: 1, ...(loggedIn ? { storageState: authenticated } : {}) });
        const page = await context.newPage(); page.setDefaultTimeout(20000);
        const cdp = await context.newCDPSession(page); await cdp.send('Network.enable');
        const urls = new Map(), responses = [], conditional = new Set();
        cdp.on('Network.requestWillBeSent', event => urls.set(event.requestId, event.request.url));
        cdp.on('Network.requestWillBeSentExtraInfo', event => {
          if (header(event.headers, 'if-none-match')) conditional.add(event.requestId);
        });
        cdp.on('Network.responseReceivedExtraInfo', event => responses.push({ id: event.requestId, status: event.statusCode,
          etag: header(event.headers, 'etag'), cacheControl: header(event.headers, 'cache-control'), timing: header(event.headers, 'server-timing') }));
        const errors = []; page.on('pageerror', error => errors.push(error.message));
        const started = performance.now();
        await page.goto(origin + '/awards/' + data.award);
        await page.waitForFunction(() => { const image = document.querySelector('main img'); return image?.complete && image.naturalWidth > 0; });
        const navigationToImageCompleteMs = performance.now() - started;
        const cold = responses.filter(row => urls.get(row.id)?.includes('/api/portal/assets?'));
        assert.ok(cold.some(row => row.status === 200), 'A fresh context must obtain the public representation');
        const identity = await page.evaluate(async () => (await fetch('/api/me/session', { cache: 'no-store' })).status);
        assert.equal(identity, loggedIn ? 200 : 401);
        if (repeat === 0) await page.screenshot({ path: path.join(output, `${viewport.width}-${loggedIn ? 'member' : 'anonymous'}-cold.png`), fullPage: true });
        const cut = responses.length;
        await page.reload();
        await page.waitForFunction(() => { const image = document.querySelector('main img'); return image?.complete && image.naturalWidth > 0; });
        const fetched = await page.evaluate(async asset => {
          const response = await fetch(asset, { cache: 'no-cache' });
          return { status: response.status, decodedBytes: (await response.arrayBuffer()).byteLength };
        }, data.assetUrl);
        await delay(50);
        const warm = responses.slice(cut).filter(row => urls.get(row.id)?.includes('/api/portal/assets?'));
        assert.ok(warm.some(row => row.status === 304), 'Chrome must revalidate a cached representation with the real BFF');
        assert.ok(warm.some(row => conditional.has(row.id)), 'The browser must actually send an entity tag');
        assert.equal(fetched.status, 200, 'Fetch presents a successfully revalidated cache entry as200');
        assert.ok(fetched.decodedBytes > 0);
        for (const response of [...cold, ...warm]) {
          assert.equal(response.cacheControl, 'public, max-age=0, must-revalidate');
          assert.match(response.timing ?? '', /^api;dur=\d+(?:\.\d+)?(?:, (?:data|query|assets|eligibility|storage);dur=\d+(?:\.\d+)?)*$/);
        }
        assert.deepEqual(errors, []);
        if (repeat === 0) await page.screenshot({ path: path.join(output, `${viewport.width}-${loggedIn ? 'member' : 'anonymous'}-warm.png`), fullPage: true });
        const safe = rows => rows.map(row => ({ status: row.status, conditional: conditional.has(row.id), etag: row.etag, cacheControl: row.cacheControl, timing: row.timing }));
        results.push({ viewport, dpr: 1, loggedIn, repeat, navigationToImageCompleteMs, cold: safe(cold), warm: safe(warm), browserFetch: fetched });
        console.log(JSON.stringify({ viewport, loggedIn, repeat, cold: cold.map(row => row.status), warm: warm.map(row => row.status) }));
        if (lastContext) await lastContext.close(); lastContext = context; lastPage = page;
      }
    }
  }
  databaseUrl.pathname = '/' + data.databaseName;
  pool = new Pool({ connectionString: databaseUrl.toString() });
  assert.equal((await pool.query("UPDATE award_certificate SET status='rejected',updated_at=now() WHERE id=$1", [data.award])).rowCount, 1);
  const withdrawn = await lastPage.evaluate(async asset => (await fetch(asset, { cache: 'no-cache' })).status, data.assetUrl);
  assert.equal(withdrawn, 404, 'A cached browser representation must not hide a current withdrawal');
  await writeFile(path.join(output, 'report.json'), JSON.stringify({
    apiSha, webSha, apiBuildId, webBuildId,
    chrome: browser.version(), network: 'loopback, unthrottled', cpu: 'unthrottled', source: 'synthetic paired production builds',
    scope: 'protocol/cache correctness only; no LCP, tail latency, OSS, cgroup or production claim', results, withdrawn,
  }, null, 2));
  await lastContext.close();
  console.log(JSON.stringify({ report: path.join(output, 'report.json'), contexts: results.length, withdrawn }));
} finally {
  await pool?.end(); await browser?.close();
  await writeFile(done, 'complete');
  const status = await Promise.race([exited, delay(30000).then(() => ({ timeout: true }))]);
  await writeFile(path.join(output, 'http.log'), log);
  if (status.timeout) { child.kill(); throw new Error('HTTP fixture did not clean up'); }
  assert.equal(status.code, 0, 'The actual paired HTTP test must also pass');
}
