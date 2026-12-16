import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pruneDecisions } from '../src/components/events/eventUtils.ts';
import {
  createEmailSyncController,
  planEmailPull,
} from '../src/components/events/emailSyncUtils.ts';
import { canonicalJSON } from '../src/components/events/syncUtils.ts';

const EMAIL = 'kun@example.test';
const TOKEN = 'device-token';
const FUTURE = '2026-12-20T20:00:00.000Z';
const PAST = '2020-06-01T20:00:00.000Z';

function decision(id, at, start) {
  return {
    status: 'applied',
    at,
    event: {
      api_id: id,
      name: id,
      url: `https://example.test/${id}`,
      start_at: start,
      end_at: start,
      timezone: 'America/Los_Angeles',
      location: 'San Francisco',
      location_type: 'offline',
      calendar_name: 'Cal',
      host_names: [],
      guest_count: 1,
      is_free: true,
      price_cents: null,
      price_currency: null,
      categories: [],
    },
  };
}

function settings(keywords, decisions, filters = {}) {
  return {
    excludeKeywords: keywords,
    selectedLocations: filters.selectedLocations ?? [],
    selectedDays: filters.selectedDays ?? [],
    newOnly: filters.newOnly ?? false,
    decisions,
  };
}

function browserKeywords() {
  return ['from-browser', ...Array.from({ length: 130 }, (_, index) => `saved-${index}`)];
}

function mailboxDecisions() {
  const decisions = {};
  for (let index = 1; index <= 8; index += 1) {
    decisions[`handled-${index}`] = decision(
      `handled-${index}`,
      '2026-12-15T00:00:00.000Z',
      FUTURE,
    );
  }
  decisions['remote-expired'] = decision('remote-expired', '2026-12-15T00:00:00.000Z', PAST);
  return decisions;
}

test('planEmailPull merges on the first connection and last-writes after that', () => {
  const local = settings(['local'], {});
  const remote = settings(['remote'], {});
  assert.equal(planEmailPull('', { settings: null, updated_at: null }, local).type, 'seed');
  const first = planEmailPull(
    '',
    { settings: remote, updated_at: '2026-12-16T00:00:00.000Z' },
    local,
  );
  assert.equal(first.type, 'merge');
  assert.deepEqual(first.settings.excludeKeywords, ['remote', 'local']);

  const newer = planEmailPull(
    '2026-12-16T00:00:00.000Z',
    { settings: remote, updated_at: '2026-12-16T01:00:00.000Z' },
    local,
  );
  assert.equal(newer.type, 'apply');
  assert.deepEqual(newer.settings.excludeKeywords, ['remote']);

  const older = planEmailPull(
    '2026-12-16T02:00:00.000Z',
    { settings: remote, updated_at: '2026-12-16T01:00:00.000Z' },
    local,
  );
  assert.equal(older.type, 'noop');
});

test('first connection keeps browser keywords and mailbox handled events', async () => {
  const keywords = browserKeywords();
  let local = settings(
    keywords,
    {
      'local-kept': decision('local-kept', '2026-12-14T00:00:00.000Z', FUTURE),
      'local-expired': decision('local-expired', '2026-12-14T00:00:00.000Z', PAST),
    },
    { selectedLocations: ['San Francisco'], selectedDays: [1], newOnly: false },
  );
  const preMergeJSON = canonicalJSON(local);
  const remoteSettings = settings(['from-mailbox'], mailboxDecisions(), {
    selectedLocations: ['Oakland'],
    selectedDays: [2],
    newOnly: true,
  });
  let remote = { settings: remoteSettings, updated_at: '2026-12-16T01:00:00.000Z' };
  const sent = [];
  let releaseRemote;
  let controller;
  controller = createEmailSyncController({
    currentSettings: () => local,
    applySettings: (incoming) => {
      const next = { ...incoming, decisions: pruneDecisions(incoming.decisions) };
      const joining = controller.snapshot().autoPushEnabled === false;
      local = next;
      if (joining) assert.equal(controller.acceptDelayedPush(preMergeJSON), null);
      return canonicalJSON(next);
    },
    pullRemote: () => {
      if (!releaseRemote) {
        return new Promise((resolve) => {
          releaseRemote = () => resolve(remote);
        });
      }
      return Promise.resolve(remote);
    },
    pushRemote: async (_email, _token, body) => {
      sent.push(body);
      return { updated_at: '2026-12-16T03:00:00.000Z' };
    },
  });

  controller.connectFromStorage(EMAIL, TOKEN, '');
  const generationAtConnect = controller.snapshot().generation;
  assert.equal(controller.acceptDelayedPush(preMergeJSON), null);

  const pullPromise = controller.runPull();
  const raced = await controller.runDelayedPush({
    json: preMergeJSON,
    generation: controller.snapshot().generation,
  });
  assert.equal(raced, false);
  assert.equal(sent.length, 0);

  releaseRemote();
  const result = await pullPromise;
  assert.equal(result.status, 'synced');
  assert.equal(sent.length, 1);

  const stored = sent[0];
  assert.ok(stored.excludeKeywords.includes('from-mailbox'));
  assert.ok(stored.excludeKeywords.includes('from-browser'));
  for (const keyword of keywords) assert.ok(stored.excludeKeywords.includes(keyword));
  assert.equal(new Set(stored.excludeKeywords).size, stored.excludeKeywords.length);
  for (let index = 1; index <= 8; index += 1) {
    assert.equal(stored.decisions[`handled-${index}`].event.name, `handled-${index}`);
  }
  assert.equal(stored.decisions['local-kept'].event.api_id, 'local-kept');
  assert.equal(stored.decisions['local-expired'], undefined);
  assert.equal(stored.decisions['remote-expired'], undefined);
  assert.deepEqual(stored.selectedLocations, ['Oakland']);
  assert.deepEqual(stored.selectedDays, [2]);
  assert.equal(stored.newOnly, true);
  assert.equal(controller.acceptDelayedPush(canonicalJSON(local)), null);
  assert.equal(
    await controller.runDelayedPush({ json: preMergeJSON, generation: generationAtConnect }),
    false,
  );
  assert.equal(sent.length, 1);

  remote = {
    settings: settings(['from-mailbox'], mailboxDecisions(), {
      selectedLocations: ['Oakland'],
      selectedDays: [2],
      newOnly: true,
    }),
    updated_at: '2026-12-16T04:00:00.000Z',
  };
  const later = await controller.runPull();
  assert.equal(later.status, 'synced');
  assert.equal(sent.length, 1, 'a later sync applies the mailbox instead of merging');
  assert.deepEqual(local.excludeKeywords, ['from-mailbox']);
  for (let index = 1; index <= 8; index += 1) {
    assert.ok(local.decisions[`handled-${index}`]);
  }
  assert.equal(sent.length, 1);
});

test('opening pull on an already-connected browser does not push the pre-pull snapshot', async () => {
  let local = settings([], {});
  const restoredKeywords = browserKeywords();
  const remote = {
    settings: settings(restoredKeywords, mailboxDecisions()),
    updated_at: '2026-12-16T02:00:00.000Z',
  };
  const sent = [];
  const controller = createEmailSyncController({
    currentSettings: () => local,
    applySettings: (incoming) => {
      const next = { ...incoming, decisions: pruneDecisions(incoming.decisions) };
      local = next;
      return canonicalJSON(next);
    },
    pullRemote: async () => remote,
    pushRemote: async (_email, _token, body) => {
      sent.push(body);
      return { updated_at: '2026-12-16T05:00:00.000Z' };
    },
  });
  controller.connectFromStorage(EMAIL, TOKEN, '2026-12-16T01:00:00.000Z');
  const prePullJSON = canonicalJSON(local);
  const generation = controller.snapshot().generation;
  assert.equal(controller.acceptDelayedPush(prePullJSON), null);

  await controller.runPull();
  assert.equal(sent.length, 0);
  assert.deepEqual(local.excludeKeywords, restoredKeywords);
  for (let index = 1; index <= 8; index += 1) {
    assert.ok(local.decisions[`handled-${index}`]);
  }
  assert.equal(await controller.runDelayedPush({ json: prePullJSON, generation }), false);
  assert.equal(sent.length, 0);
  assert.equal(controller.acceptDelayedPush(canonicalJSON(local)), null);
});

test('empty mailbox is seeded from this browser and a failed join does not push', async () => {
  const local = settings(browserKeywords(), {
    'local-kept': decision('local-kept', '2026-12-14T00:00:00.000Z', FUTURE),
  });
  const sent = [];
  const controller = createEmailSyncController({
    currentSettings: () => local,
    applySettings: () => {
      throw new Error('seed must not apply remote settings');
    },
    pullRemote: async () => ({ settings: null, updated_at: null }),
    pushRemote: async (_email, _token, body) => {
      sent.push(body);
      return { updated_at: '2026-12-16T03:00:00.000Z' };
    },
  });
  controller.connectFromStorage(EMAIL, TOKEN, '');
  const seeded = await controller.runPull();
  assert.equal(seeded.status, 'synced');
  assert.deepEqual(sent[0].excludeKeywords, local.excludeKeywords);
  assert.equal(sent[0].decisions['local-kept'].event.api_id, 'local-kept');

  const failing = createEmailSyncController({
    currentSettings: () => local,
    applySettings: (incoming) => canonicalJSON(incoming),
    pullRemote: async () => {
      throw new Error('offline');
    },
    pushRemote: async () => {
      throw new Error('push should not run');
    },
  });
  failing.connectFromStorage(EMAIL, TOKEN, '');
  await assert.rejects(() => failing.runPull(), /offline/);
  assert.equal(failing.snapshot().autoPushEnabled, false);
  assert.equal(failing.acceptDelayedPush(canonicalJSON(local)), null);
});
