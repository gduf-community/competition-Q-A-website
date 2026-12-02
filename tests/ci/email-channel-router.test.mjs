import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { test } from 'node:test';

const payload = { to: ['synthetic@example.invalid'], subject: 'synthetic', html: 'synthetic', text: 'synthetic' };

class QuotaError extends Error { constructor(kind) { super(); this.quotaKind = kind; } }
class Misconfigured extends Error {}
class RateLimited extends Error {}
class Rejected extends Error {}
class Unconfirmed extends Error {}

function load(path, names, mocks) {
  const source = readFileSync(new URL('../../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n').replace(/^import[\s\S]*?;\n/gm, '').replace(/\bexport /g, '');
  return vm.runInNewContext(stripTypeScriptTypes(source) + `\n({${names}})`, { AbortSignal, ...mocks });
}

function channelsOf(groups) {
  return groups.map(([id, quotaGroup], i) => ({
    id, provider: 'resend', apiKey: 'synthetic-key', from: 'sender@example.invalid',
    priority: i, quotaGroup, enabled: true,
  }));
}

function makeRouter(channels, onSend) {
  const exhausted = new Map();
  const marks = [];
  const calls = [];
  const quota = {
    isExhausted: async (group) => exhausted.has(group),
    markExhausted: async (group) => { exhausted.set(group, true); marks.push(group); },
  };
  const sendResendEmail = async (p, channel) => { calls.push(channel.id); return onSend(channel, p); };
  const { sendResendEmailViaChannels } = load('src/lib/server/email/email-channel-router.ts', 'sendResendEmailViaChannels', {
    resolveResendChannels: () => channels,
    getQuotaState: () => quota,
    sendResendEmail,
    EmailQuotaExceededError: QuotaError,
    EmailMisconfiguredError: Misconfigured,
  });
  return { send: sendResendEmailViaChannels, calls, marks, exhausted };
}

test('A success posts only to A; B and C never called', async () => {
  const channels = channelsOf([['resend-a', 'gA'], ['resend-b', 'gB'], ['resend-c', 'gC']]);
  const r = makeRouter(channels, () => ({ id: 'mail-1' }));
  assert.deepEqual(await r.send(payload), { id: 'mail-1' });
  assert.deepEqual(r.calls, ['resend-a']);
  assert.deepEqual(r.marks, []);
});

test('A daily quota switches to B once with the same payload; cooldown skips A afterwards', async () => {
  const channels = channelsOf([['resend-a', 'gA'], ['resend-b', 'gB'], ['resend-c', 'gC']]);
  const seen = [];
  const r = makeRouter(channels, (channel, p) => {
    seen.push(p);
    if (channel.id === 'resend-a') throw new QuotaError('daily');
    return { id: 'mail-1' };
  });
  assert.deepEqual(await r.send(payload), { id: 'mail-1' });
  assert.deepEqual(r.calls, ['resend-a', 'resend-b']);
  assert.deepEqual(r.marks, ['gA']);
  // A's quota group is now exhausted: next send goes straight to B.
  await r.send(payload);
  assert.deepEqual(r.calls, ['resend-a', 'resend-b', 'resend-b']);
  assert.deepEqual(seen, [payload, payload, payload]);
});

test('A monthly then B monthly fall through to C; all exhausted keeps the quota error', async () => {
  const channels = channelsOf([['resend-a', 'gA'], ['resend-b', 'gB'], ['resend-c', 'gC']]);
  const r = makeRouter(channels, () => { throw new QuotaError('monthly'); });
  await assert.rejects(r.send(payload), QuotaError);
  assert.deepEqual(r.calls, ['resend-a', 'resend-b', 'resend-c']);
  assert.deepEqual(r.marks, ['gA', 'gB', 'gC']);
});

test('channels sharing one quotaGroup: A exhaustion skips same-group B and C', async () => {
  const channels = channelsOf([['resend-a', 'shared'], ['resend-b', 'shared'], ['resend-c', 'shared']]);
  const r = makeRouter(channels, () => { throw new QuotaError('daily'); });
  await assert.rejects(r.send(payload), QuotaError);
  assert.deepEqual(r.calls, ['resend-a']);
  assert.deepEqual(r.marks, ['shared']);
});

test('a mixed group still reaches an independent channel after a shared group exhausts', async () => {
  const channels = channelsOf([['resend-a', 'shared'], ['resend-b', 'shared'], ['resend-c', 'gC']]);
  const r = makeRouter(channels, (channel) => {
    if (channel.id === 'resend-c') return { id: 'mail-1' };
    throw new QuotaError('daily');
  });
  assert.deepEqual(await r.send(payload), { id: 'mail-1' });
  // A exhausts "shared", B is skipped (same group), C has an independent group and succeeds.
  assert.deepEqual(r.calls, ['resend-a', 'resend-c']);
  assert.deepEqual(r.marks, ['shared']);
});

for (const [label, err] of [
  ['plain rate limit (429)', new RateLimited()],
  ['definitive rejection (400/401/403/422)', new Rejected()],
  ['misconfigured', new Misconfigured()],
  ['unconfirmed acceptance', new Unconfirmed()],
  ['network failure', new Error('offline')],
]) test(`no second POST on ${label}`, async () => {
  const channels = channelsOf([['resend-a', 'gA'], ['resend-b', 'gB'], ['resend-c', 'gC']]);
  const r = makeRouter(channels, () => { throw err; });
  await assert.rejects(r.send(payload), (e) => e === err);
  assert.deepEqual(r.calls, ['resend-a']);
  assert.deepEqual(r.marks, []);
});

test('cooldown expiry recovers A instead of sticking to B', async () => {
  const channels = channelsOf([['resend-a', 'gA'], ['resend-b', 'gB'], ['resend-c', 'gC']]);
  let aQuota = true;
  const r = makeRouter(channels, (channel) => {
    if (channel.id === 'resend-a' && aQuota) throw new QuotaError('daily');
    return { id: 'mail-1' };
  });
  await r.send(payload);
  assert.deepEqual(r.calls, ['resend-a', 'resend-b']);
  r.exhausted.delete('gA'); // simulate TTL expiry
  aQuota = false;           // quota recovered
  await r.send(payload);
  assert.deepEqual(r.calls, ['resend-a', 'resend-b', 'resend-a']);
});

test('an already-cancelled request never dispatches any channel', async () => {
  const channels = channelsOf([['resend-a', 'gA'], ['resend-b', 'gB'], ['resend-c', 'gC']]);
  const controller = new AbortController();
  controller.abort();
  const r = makeRouter(channels, () => { throw new Error('must not send'); });
  await assert.rejects(r.send(payload, { signal: controller.signal }), (e) => e instanceof Error);
  assert.deepEqual(r.calls, []);
});

test('all quota groups already exhausted surfaces quota error, not misconfiguration', async () => {
  const channels = channelsOf([['resend-a', 'gA'], ['resend-b', 'gB'], ['resend-c', 'gC']]);
  const r = makeRouter(channels, () => { throw new Error('must not send'); });
  r.exhausted.set('gA', true);
  r.exhausted.set('gB', true);
  r.exhausted.set('gC', true);
  await assert.rejects(r.send(payload), QuotaError);
  assert.deepEqual(r.calls, []);
  assert.deepEqual(r.marks, []);
});

test('no channels configured surfaces misconfiguration', async () => {
  const { sendResendEmailViaChannels } = load('src/lib/server/email/email-channel-router.ts', 'sendResendEmailViaChannels', {
    resolveResendChannels: () => { throw new Misconfigured(); },
    getQuotaState: () => ({ isExhausted: async () => false, markExhausted: async () => {} }),
    sendResendEmail: async () => { throw new Error('must not send'); },
    EmailQuotaExceededError: QuotaError,
    EmailMisconfiguredError: Misconfigured,
  });
  await assert.rejects(sendResendEmailViaChannels(payload), Misconfigured);
});
