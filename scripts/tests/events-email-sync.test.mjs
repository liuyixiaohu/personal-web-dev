import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleEventsSyncRequest } from '../../src/server/events-sync.ts';

function makeEnv() {
  const kv = new Map();
  return {
    EVENTS_SYNC: {
      get: async (key) => kv.get(key) ?? null,
      put: async (key, value) => void kv.set(key, value),
      delete: async (key) => void kv.delete(key),
    },
    SITE_URL: 'https://example.test',
    EMAIL_FROM: 'Events <events@example.test>',
    _kv: kv,
  };
}

function fixture() {
  const env = makeEnv();
  const sent = [];
  const deps = {
    sendResendEmail: async (_env, payload, idempotencyKey) => {
      sent.push({ payload, idempotencyKey });
    },
  };
  async function post(action, body) {
    const request = new Request(`https://example.test/api/events-sync/${action}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    });
    const response = await handleEventsSyncRequest(action, request, env, deps);
    return {
      status: response.status,
      data: await response.json().catch(() => null),
    };
  }
  async function getConfirm(url) {
    const request = new Request(url, { method: 'GET' });
    const response = await handleEventsSyncRequest('confirm', request, env, deps);
    return {
      status: response.status,
      body: await response.text(),
    };
  }
  return { env, sent, post, getConfirm };
}

function emptySettings() {
  return {
    excludeKeywords: [],
    selectedLocations: [],
    selectedDays: [],
    newOnly: false,
    decisions: {},
  };
}

function confirmTokenFrom(payload) {
  const text = typeof payload === 'string' ? payload : payload?.text || '';
  const match = text.match(/\/api\/events-sync\/confirm\?token=([a-f0-9]{64})/);
  if (!match) throw new Error('confirmation URL missing from email');
  return match[1];
}

test('request endpoint returns the generic message for any input shape', async () => {
  const { post, sent, env } = fixture();

  const malformed = await post('request', { notEmail: 1 });
  assert.equal(malformed.status, 200);
  assert.ok(malformed.data.message.startsWith('If that address'));
  assert.equal(sent.length, 0);

  const invalid = await post('request', { email: 'not-an-email' });
  assert.equal(invalid.status, 200);
  assert.ok(invalid.data.message.startsWith('If that address'));
  assert.equal(sent.length, 0);

  const ok = await post('request', { email: 'user@example.test' });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.message.startsWith('If that address'));
  assert.equal(sent.length, 1);
  assert.ok(sent[0].payload.text.includes('https://example.test/api/events-sync/confirm?token='));
  assert.equal(sent[0].payload.to[0], 'user@example.test');
  const confirmKeys = [...env._kv.keys()].filter((k) => k.startsWith('events-sync-confirm:'));
  assert.equal(confirmKeys.length, 1);
});

test('cooldown suppresses a burst of confirmation emails for the same address', async () => {
  const { post, sent } = fixture();
  await post('request', { email: 'user@example.test' });
  await post('request', { email: 'USER@example.test' });
  await post('request', { email: '  user@example.test  ' });
  assert.equal(sent.length, 1);
});

test('confirmation link enrols the browser and settings round-trip over pull and push', async () => {
  const { post, getConfirm, sent, env } = fixture();
  await post('request', { email: 'kun@example.test' });
  const token = confirmTokenFrom(sent[0].payload);

  const confirm = await getConfirm(`https://example.test/api/events-sync/confirm?token=${token}`);
  assert.equal(confirm.status, 200);
  const deviceTokenMatch = confirm.body.match(
    /localStorage\.setItem\('events\.sync\.deviceToken',"([a-f0-9]{64})"\)/,
  );
  assert.ok(deviceTokenMatch, 'confirmation page should write a device token');
  const deviceToken = deviceTokenMatch[1];
  assert.ok(confirm.body.includes('kun@example.test'));

  const secondUse = await getConfirm(`https://example.test/api/events-sync/confirm?token=${token}`);
  assert.equal(secondUse.status, 400, 'confirmation link must be single-use');

  const pullEmpty = await post('pull', { email: 'kun@example.test', deviceToken });
  assert.equal(pullEmpty.status, 200);
  assert.equal(pullEmpty.data.settings, null);

  const settings = emptySettings();
  settings.excludeKeywords = ['foo', 'bar'];
  settings.selectedDays = [1, 2];
  settings.decisions.evt1 = {
    status: 'applied',
    at: '2026-12-15T00:00:00.000Z',
    event: {
      api_id: 'evt1',
      name: 'Test',
      start_at: '2026-12-16T00:00:00.000Z',
      end_at: '2026-12-16T01:00:00.000Z',
      url: 'https://example.test/evt1',
    },
  };
  const pushed = await post('push', {
    email: 'kun@example.test',
    deviceToken,
    settings,
  });
  assert.equal(pushed.status, 200);
  assert.ok(typeof pushed.data.updated_at === 'string');

  const pulled = await post('pull', { email: 'kun@example.test', deviceToken });
  assert.equal(pulled.status, 200);
  assert.deepEqual(pulled.data.settings.excludeKeywords, ['foo', 'bar']);
  assert.deepEqual(pulled.data.settings.selectedDays, [1, 2]);
  assert.equal(pulled.data.settings.decisions.evt1.event.name, 'Test');

  const mailboxKeys = [...env._kv.keys()].filter((k) => k.startsWith('events-mailbox:'));
  assert.equal(mailboxKeys.length, 1);
  const stored = JSON.parse(env._kv.get(mailboxKeys[0]));
  for (const hash of stored.deviceTokenHashes) {
    assert.match(hash, /^[a-f0-9]{64}$/, 'device tokens must be stored as a hash only');
  }
  const kvBlob = JSON.stringify([...env._kv.entries()]);
  assert.ok(!kvBlob.includes(deviceToken), 'raw device token must not appear anywhere in KV');
});

test("typing someone else's email never reveals or changes that mailbox", async () => {
  const { post, getConfirm, sent } = fixture();
  await post('request', { email: 'owner@example.test' });
  const token = confirmTokenFrom(sent[0].payload);
  const confirm = await getConfirm(`https://example.test/api/events-sync/confirm?token=${token}`);
  const ownerToken = confirm.body.match(
    /localStorage\.setItem\('events\.sync\.deviceToken',"([a-f0-9]{64})"\)/,
  )[1];
  const settings = emptySettings();
  settings.excludeKeywords = ['secret'];
  await post('push', {
    email: 'owner@example.test',
    deviceToken: ownerToken,
    settings,
  });

  const forgedToken = 'a'.repeat(64);
  const forgedPull = await post('pull', {
    email: 'owner@example.test',
    deviceToken: forgedToken,
  });
  assert.equal(forgedPull.status, 401);
  assert.equal(forgedPull.data.settings, undefined);

  const forgedPush = await post('push', {
    email: 'owner@example.test',
    deviceToken: forgedToken,
    settings: { ...emptySettings(), excludeKeywords: ['hijack'] },
  });
  assert.equal(forgedPush.status, 401);

  const verify = await post('pull', {
    email: 'owner@example.test',
    deviceToken: ownerToken,
  });
  assert.deepEqual(verify.data.settings.excludeKeywords, ['secret']);
});

test("disconnect removes only the calling browser's token", async () => {
  const { post, getConfirm, sent, env } = fixture();

  await post('request', { email: 'kun@example.test' });
  const firstConfirm = await getConfirm(
    `https://example.test/api/events-sync/confirm?token=${confirmTokenFrom(sent[0].payload)}`,
  );
  const firstToken = firstConfirm.body.match(
    /localStorage\.setItem\('events\.sync\.deviceToken',"([a-f0-9]{64})"\)/,
  )[1];

  // A second confirmation (after the per-address cooldown clears) adds a
  // second device token without displacing the first.
  const emailHashKey = [...env._kv.keys()].find((k) => k.startsWith('events-sync-cooldown:'));
  if (emailHashKey) env._kv.delete(emailHashKey);
  await post('request', { email: 'kun@example.test' });
  const secondConfirm = await getConfirm(
    `https://example.test/api/events-sync/confirm?token=${confirmTokenFrom(sent[1].payload)}`,
  );
  const secondToken = secondConfirm.body.match(
    /localStorage\.setItem\('events\.sync\.deviceToken',"([a-f0-9]{64})"\)/,
  )[1];

  const settings = emptySettings();
  settings.excludeKeywords = ['keep-me'];
  await post('push', { email: 'kun@example.test', deviceToken: firstToken, settings });

  const disconnected = await post('disconnect', {
    email: 'kun@example.test',
    deviceToken: firstToken,
  });
  assert.equal(disconnected.status, 200);

  const firstAfter = await post('pull', { email: 'kun@example.test', deviceToken: firstToken });
  assert.equal(firstAfter.status, 401);

  const secondAfter = await post('pull', { email: 'kun@example.test', deviceToken: secondToken });
  assert.equal(secondAfter.status, 200);
  assert.deepEqual(secondAfter.data.settings.excludeKeywords, ['keep-me']);
});

test('expired or unknown confirmation tokens return 4xx without a device token', async () => {
  const { getConfirm } = fixture();
  const bad = await getConfirm('https://example.test/api/events-sync/confirm?token=zzz');
  assert.equal(bad.status, 400);
  assert.ok(!/events\.sync\.deviceToken/.test(bad.body));

  const unknown = await getConfirm(
    `https://example.test/api/events-sync/confirm?token=${'f'.repeat(64)}`,
  );
  assert.equal(unknown.status, 400);
  assert.ok(!/events\.sync\.deviceToken/.test(unknown.body));
});
