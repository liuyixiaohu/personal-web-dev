import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildCandidatePool,
  classifyUrl,
  isInWindow,
  parseRssItems,
} from '../../src/lib/mckinsey/articles.ts';
import {
  CAPABILITY_CATALOG,
  INDUSTRY_CATALOG,
  articleMeta,
  articleVisible,
  defaultFilterSettings,
  parseFilterSettings,
  sectionDecision,
  sectionSelected,
  sectionsFor,
  sortArticles,
  titleExcluded,
  toggleSection,
} from '../../src/lib/mckinsey/filters.ts';
import { parseDecisions, pruneDecisions } from '../../src/lib/mckinsey/decisions.ts';
import { handleMckinseySyncRequest } from '../../src/server/mckinsey-sync.ts';

const NOW = new Date('2026-12-16T15:00:00Z');

function article(overrides) {
  return {
    id: 'id',
    title: 'An ordinary article',
    url: 'https://www.mckinsey.com/industries/retail/our-insights/example',
    published: '2026-12-10',
    capability: null,
    industry: 'retail',
    book: false,
    ...overrides,
  };
}

test('only the named sections start excluded, and every other section is kept', () => {
  const settings = defaultFilterSettings();
  const industry = (slug) => sectionDecision(slug, settings.excludedIndustries);
  const capability = (slug) => sectionDecision(slug, settings.excludedCapabilities);

  for (const slug of [
    'life-sciences',
    'aerospace-and-defense',
    'chemicals',
    'metals-and-mining',
    'public-sector',
    'social-sector',
    'semiconductors',
    'automotive-and-assembly',
    'industrials',
    'engineering-construction-and-building-materials',
  ]) {
    assert.equal(industry(slug), 'excluded', slug);
  }
  for (const slug of [
    'private-capital',
    'travel',
    'packaging-and-paper',
    'retail',
    'financial-services',
    'consumer-packaged-goods',
    'healthcare',
    'technology-media-and-telecommunications',
    'agriculture',
  ]) {
    assert.equal(industry(slug), 'kept', slug);
    assert.equal(settings.excludedIndustries.includes(slug), false);
  }
  assert.equal(capability('sustainability'), 'excluded');
  assert.equal(capability('geopolitics'), 'excluded');
  for (const slug of [
    'people-and-organization',
    'risk-and-resilience',
    'business-building',
    'm-and-a',
    'strategy-and-corporate-finance',
    'operations',
    'growth-marketing-and-sales',
    'quantumblack',
    'tech-and-ai',
  ]) {
    assert.equal(capability(slug), 'kept', slug);
    assert.equal(settings.excludedCapabilities.includes(slug), false);
  }
  assert.deepEqual(settings.excludeKeywords, []);
  assert.equal('keptIndustries' in settings, false);
  assert.equal('keptCapabilities' in settings, false);
  assert.equal(
    INDUSTRY_CATALOG.some((section) => section.slug === 'pharmaceuticals'),
    false,
  );
  assert.equal(
    CAPABILITY_CATALOG.some((section) => section.slug === 'mergers-and-acquisitions'),
    false,
  );
  assert.equal(
    CAPABILITY_CATALOG.some((section) => section.slug === 'm-and-a'),
    true,
  );
});

test('a section is excluded on either URL axis, and a keep does not rescue the other axis', () => {
  const settings = defaultFilterSettings();
  assert.equal(
    articleVisible(article({ industry: 'life-sciences', capability: null }), settings),
    false,
  );
  assert.equal(articleVisible(article({ industry: 'retail' }), settings), true);
  assert.equal(articleVisible(article({ industry: 'financial-services' }), settings), true);
  assert.equal(
    articleVisible(
      article({
        industry: null,
        capability: 'operations',
        title: 'Mastering the high-stakes art of pharma production ramp-ups',
        url: 'https://www.mckinsey.com/capabilities/operations/our-insights/pharma-ramp-ups',
      }),
      settings,
    ),
    true,
  );
  assert.equal(
    articleVisible(
      article({
        industry: 'life-sciences',
        capability: 'people-and-organization',
        title: 'A life sciences piece filed under both',
      }),
      settings,
    ),
    false,
  );
  assert.equal(
    articleVisible(
      article({
        industry: 'retail',
        capability: 'sustainability',
      }),
      settings,
    ),
    false,
  );
});

test('a newly seen section is kept', () => {
  const settings = defaultFilterSettings();
  const fresh = article({
    industry: 'agriculture',
    title: 'A new industry section',
    url: 'https://www.mckinsey.com/industries/agriculture/our-insights/new',
  });
  assert.equal(articleVisible(fresh, settings), true);
  const visible = sectionsFor('industry', settings, [fresh]);
  const agriculture = visible.find((section) => section.slug === 'agriculture');
  assert.ok(agriculture);
  assert.equal(agriculture.selected, true);
  assert.equal(articleMeta(fresh), 'Agriculture');
  const financial = visible.find((section) => section.slug === 'financial-services');
  assert.equal(financial.selected, true);
  assert.equal(sectionSelected('life-sciences', 'industry', settings), false);
  assert.equal(sectionSelected('healthcare', 'industry', settings), true);
  assert.equal(sectionSelected('sustainability', 'capability', settings), false);
  assert.equal(sectionSelected('operations', 'capability', settings), true);
  assert.equal(settings.industriesShowAll, false);
  assert.equal(settings.capabilitiesShowAll, false);
});

test('title keywords match the title only and are empty by default', () => {
  const settings = defaultFilterSettings();
  assert.equal(titleExcluded('The pharma operations reset', settings.excludeKeywords), false);
  const withKeyword = { ...settings, excludeKeywords: ['pharma'] };
  assert.equal(
    articleVisible(
      article({ title: 'The pharma operations reset', industry: 'retail' }),
      withKeyword,
    ),
    false,
  );
  assert.equal(
    articleVisible(article({ title: 'State of fashion', industry: 'retail' }), withKeyword),
    true,
  );
  assert.equal(
    articleVisible(
      article({
        title: 'State of fashion',
        industry: 'retail',
        description: 'A note that mentions pharma only in the summary',
      }),
      withKeyword,
    ),
    true,
  );
});

test('clicking selects a section, and clearing a row shows every section', () => {
  const known = INDUSTRY_CATALOG.map((section) => section.slug);
  let settings = defaultFilterSettings();
  assert.equal(sectionSelected('financial-services', 'industry', settings), true);
  settings = toggleSection(settings, 'industry', 'financial-services', known);
  assert.equal(sectionSelected('financial-services', 'industry', settings), false);
  assert.equal(articleVisible(article({ industry: 'financial-services' }), settings), false);
  settings = toggleSection(settings, 'industry', 'financial-services', known);
  assert.equal(sectionSelected('financial-services', 'industry', settings), true);
  settings = toggleSection(settings, 'industry', 'life-sciences', known);
  assert.equal(sectionSelected('life-sciences', 'industry', settings), true);
  assert.equal(articleVisible(article({ industry: 'life-sciences' }), settings), true);

  settings = defaultFilterSettings();
  for (const slug of known) {
    if (sectionSelected(slug, 'industry', settings)) {
      settings = toggleSection(settings, 'industry', slug, known);
    }
  }
  assert.equal(settings.industriesShowAll, true);
  assert.equal(sectionSelected('life-sciences', 'industry', settings), false);
  assert.equal(sectionSelected('healthcare', 'industry', settings), false);
  assert.equal(articleVisible(article({ industry: 'life-sciences' }), settings), true);
  assert.equal(articleVisible(article({ industry: 'healthcare' }), settings), true);
  assert.equal(
    articleVisible(
      article({
        industry: null,
        capability: 'sustainability',
        url: 'https://www.mckinsey.com/capabilities/sustainability/our-insights/example',
      }),
      settings,
    ),
    false,
  );

  settings = toggleSection(settings, 'industry', 'healthcare', known);
  assert.equal(settings.industriesShowAll, false);
  assert.equal(sectionSelected('healthcare', 'industry', settings), true);
  assert.equal(sectionSelected('retail', 'industry', settings), false);
  assert.equal(articleVisible(article({ industry: 'healthcare' }), settings), true);
  assert.equal(articleVisible(article({ industry: 'retail' }), settings), false);
  const later = article({ industry: 'agriculture' });
  assert.equal(articleVisible(later, settings), true);
  assert.equal(
    sectionsFor('industry', settings, [later]).find((section) => section.slug === 'agriculture')
      .selected,
    true,
  );

  const legacy = parseFilterSettings({
    excludedIndustries: defaultFilterSettings().excludedIndustries,
    excludedCapabilities: defaultFilterSettings().excludedCapabilities,
    excludeKeywords: [],
    keptIndustries: ['life-sciences'],
    keptCapabilities: ['sustainability'],
  });
  assert.equal(legacy.industriesShowAll, false);
  assert.equal(legacy.capabilitiesShowAll, false);
  assert.equal(sectionDecision('life-sciences', legacy.excludedIndustries), 'excluded');
  assert.equal(sectionSelected('life-sciences', 'industry', legacy), false);
  assert.equal('keptIndustries' in legacy, false);
  assert.deepEqual(legacy.decisions, {});

  const read = {
    status: 'read',
    at: '2026-12-16T12:00:00.000Z',
    article: {
      id: 'article-1',
      title: 'A read article',
      url: 'https://www.mckinsey.com/industries/retail/our-insights/read',
      published: '2026-12-10',
      description: '',
      capability: null,
      industry: 'retail',
      book: false,
    },
  };
  const parsed = parseDecisions({
    'article-1': read,
    'article-2': { ...read, status: 'ignored', article: { ...read.article, id: 'article-2' } },
  });
  assert.equal(parsed['article-1'].status, 'read');
  const pruned = pruneDecisions(
    {
      old: {
        ...read,
        article: { ...read.article, id: 'old', published: '2026-12-01' },
      },
      fresh: read,
    },
    NOW,
  );
  assert.equal(pruned.old, undefined);
  assert.equal(pruned.fresh.status, 'read');
  const keptLive = pruneDecisions(
    { old: { ...read, article: { ...read.article, id: 'old', published: '2026-12-01' } } },
    NOW,
    new Set(['old']),
  );
  assert.equal(keptLive.old.status, 'read');
});

test('URL classification ignores category tags and drops podcasts and test pages', () => {
  const retail = classifyUrl(
    'https://www.mckinsey.com/industries/retail/our-insights/state-of-fashion',
  );
  assert.equal(retail.industry, 'retail');
  assert.equal(retail.capability, null);
  assert.equal(
    classifyUrl('https://mckinsey.com/capabilities/m-and-a/our-insights/example').capability,
    'm-and-a',
  );
  assert.equal(
    classifyUrl(
      'https://www.mckinsey.com/featured-insights/insights-on-europe/podcasts-and-videos/europe-on-the-move',
    ).podcast,
    true,
  );
  assert.equal(
    classifyUrl(
      'https://www.mckinsey.com/featured-insights/future-of-asia/future-of-asia-podcasts/a-reset',
    ).podcast,
    true,
  );
  assert.equal(classifyUrl('https://mckinsey.com/what-is-cloud-computing--test').test, true);
  assert.equal(
    classifyUrl('https://mckinsey.com/industries/healthcare/our-insights/testing-article-cs').test,
    true,
  );
  assert.equal(
    classifyUrl(
      'https://mckinsey.com/our-people/what-is-cloud-computing1-for-product-testing-only---hidden-from-search',
    ).test,
    true,
  );
  const book = classifyUrl(
    'https://www.mckinsey.com/featured-insights/mckinsey-on-books/author-talks-example',
  );
  assert.equal(book.book, true);
  assert.equal(book.capability, null);
  assert.equal(book.industry, null);
});

test('the candidate pool is the last 14 days, without podcasts or test pages, books last', () => {
  assert.equal(isInWindow('2026-12-02', NOW), true);
  assert.equal(isInWindow('2026-12-01', NOW), false);
  assert.equal(isInWindow('2026-12-17', NOW), true);
  assert.equal(isInWindow('2026-12-18', NOW), false);

  const xml = `<?xml version="1.0"?>
  <rss><channel>
    <item>
      <title>Retail stays</title>
      <description>Retail summary for the feed.</description>
      <link>https://www.mckinsey.com/industries/retail/our-insights/retail-stays</link>
      <guid>retail</guid>
      <pubDate>Tue, 10 Dec 2026</pubDate>
      <category>Pharmaceuticals</category>
    </item>
    <item>
      <title>Too old</title>
      <link>https://www.mckinsey.com/industries/retail/our-insights/too-old</link>
      <guid>old</guid>
      <pubDate>Mon, 01 Dec 2026</pubDate>
    </item>
    <item>
      <title>A podcast</title>
      <link>https://www.mckinsey.com/featured-insights/future-of-asia/future-of-asia-podcasts/episode</link>
      <guid>pod</guid>
      <pubDate>Mon, 15 Dec 2026</pubDate>
    </item>
    <item>
      <title>A test page</title>
      <link>https://www.mckinsey.com/what-is-cloud-computing--test</link>
      <guid>test</guid>
      <pubDate>Mon, 15 Dec 2026</pubDate>
    </item>
    <item>
      <title>Author talks &amp; hierarchies</title>
      <link>https://www.mckinsey.com/featured-insights/mckinsey-on-books/author-talks</link>
      <guid>book</guid>
      <pubDate>Wed, 16 Dec 2026</pubDate>
    </item>
    <item>
      <title>Newest ordinary</title>
      <link>https://www.mckinsey.com/capabilities/tech-and-ai/our-insights/newest</link>
      <guid>new</guid>
      <pubDate>Wed, 16 Dec 2026</pubDate>
    </item>
  </channel></rss>`;

  const parsed = parseRssItems(xml);
  const retailItem = parsed.find((item) => item.id === 'retail');
  assert.equal(retailItem.industry, 'retail');
  assert.equal(retailItem.capability, null);
  const pool = buildCandidatePool(xml, NOW);
  assert.deepEqual(
    pool.map((item) => item.id),
    ['retail', 'book', 'new'],
  );
  assert.equal(
    pool.find((item) => item.id === 'retail').description,
    'Retail summary for the feed.',
  );
  assert.equal(pool.find((item) => item.id === 'book').description, '');
  assert.equal(pool.find((item) => item.id === 'book').book, true);
  assert.equal(pool.find((item) => item.id === 'book').title, 'Author talks & hierarchies');
  const ordered = sortArticles(pool);
  assert.deepEqual(
    ordered.map((item) => item.id),
    ['new', 'retail', 'book'],
  );
  assert.equal(articleMeta(ordered[2]), 'Interview');
});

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
    sendResendEmail: async (_env, payload) => {
      sent.push(payload);
    },
  };
  async function post(action, body) {
    const request = new Request(`https://example.test/api/mckinsey-sync/${action}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    });
    const response = await handleMckinseySyncRequest(action, request, env, deps);
    return { status: response.status, data: await response.json().catch(() => null) };
  }
  async function getConfirm(url) {
    const response = await handleMckinseySyncRequest('confirm', new Request(url), env, deps);
    return { status: response.status, body: await response.text() };
  }
  return { env, sent, post, getConfirm };
}

function confirmTokenFrom(payload) {
  const match = String(payload.text || '').match(/token=([a-f0-9]{64})/);
  if (!match) throw new Error('confirmation URL missing');
  return match[1];
}

function deviceTokenFrom(body) {
  const match = body.match(/mckinsey\.sync\.deviceToken","([a-f0-9]{64})"/);
  assert.ok(match, body);
  return match[1];
}

test('mckinsey sync confirms one browser and does not touch events records', async () => {
  const { env, sent, post, getConfirm } = fixture();
  env._kv.set('events-mailbox:preset', '{"settings":"events"}');
  env._kv.set('sync:legacy', 'keep');

  const requested = await post('request', { email: 'kun@example.test' });
  assert.equal(requested.status, 200);
  assert.match(requested.data.message, /^If that address/);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /McKinsey article filters/);
  assert.match(sent[0].text, /does not subscribe you to article recommendations/);

  const again = await post('request', { email: 'KUN@example.test' });
  assert.equal(again.status, 200);
  assert.equal(sent.length, 1);

  const confirm = await getConfirm(
    `https://example.test/api/mckinsey-sync/confirm?token=${confirmTokenFrom(sent[0])}`,
  );
  assert.equal(confirm.status, 200);
  assert.match(confirm.body, /mckinsey\.sync\.email/);
  assert.doesNotMatch(confirm.body, /events\.sync\.deviceToken/);
  const token = deviceTokenFrom(confirm.body);
  const reused = await getConfirm(
    `https://example.test/api/mckinsey-sync/confirm?token=${confirmTokenFrom(sent[0])}`,
  );
  assert.equal(reused.status, 400);

  const settings = defaultFilterSettings();
  settings.excludeKeywords = ['pharma'];
  const pushed = await post('push', { email: 'kun@example.test', deviceToken: token, settings });
  assert.equal(pushed.status, 200);
  const pulled = await post('pull', { email: 'kun@example.test', deviceToken: token });
  assert.deepEqual(pulled.data.settings.excludeKeywords, ['pharma']);
  assert.equal(pulled.data.settings.keptIndustries, undefined);
  assert.equal(pulled.data.settings.excludedIndustries.includes('financial-services'), false);
  assert.equal(pulled.data.settings.excludedIndustries.includes('life-sciences'), true);
  assert.deepEqual(pulled.data.settings.decisions, {});

  const marked = {
    ...settings,
    decisions: {
      'article-1': {
        status: 'read',
        at: '2026-12-16T12:00:00.000Z',
        article: {
          id: 'article-1',
          title: 'A read article',
          url: 'https://www.mckinsey.com/industries/retail/our-insights/read',
          published: '2026-12-10',
          description: 'A short summary.',
          capability: null,
          industry: 'retail',
          book: false,
        },
      },
    },
  };
  const markedPush = await post('push', {
    email: 'kun@example.test',
    deviceToken: token,
    settings: marked,
  });
  assert.equal(markedPush.status, 200);
  const markedPull = await post('pull', { email: 'kun@example.test', deviceToken: token });
  assert.equal(markedPull.data.settings.decisions['article-1'].status, 'read');
  assert.equal(
    markedPull.data.settings.decisions['article-1'].article.description,
    'A short summary.',
  );
  const restored = { ...marked, decisions: {} };
  await post('push', { email: 'kun@example.test', deviceToken: token, settings: restored });

  const invalid = await post('push', {
    email: 'kun@example.test',
    deviceToken: token,
    settings: {
      ...defaultFilterSettings(),
      excludedIndustries: ['not a slug'],
    },
  });
  assert.equal(invalid.status, 400);
  const still = await post('pull', { email: 'kun@example.test', deviceToken: token });
  assert.deepEqual(still.data.settings.excludeKeywords, ['pharma']);

  assert.equal(env._kv.get('events-mailbox:preset'), '{"settings":"events"}');
  assert.equal(env._kv.get('sync:legacy'), 'keep');
  for (const key of env._kv.keys()) {
    if (key.startsWith('mckinsey-')) continue;
    assert.ok(key === 'events-mailbox:preset' || key === 'sync:legacy', key);
  }
  const blob = JSON.stringify([...env._kv.entries()]);
  assert.equal(blob.includes(token), false);
});

test("another person's email cannot read or change these filters", async () => {
  const { sent, post, getConfirm } = fixture();
  await post('request', { email: 'owner@example.test' });
  const confirm = await getConfirm(
    `https://example.test/api/mckinsey-sync/confirm?token=${confirmTokenFrom(sent[0])}`,
  );
  const ownerToken = deviceTokenFrom(confirm.body);
  const settings = defaultFilterSettings();
  settings.excludeKeywords = ['owner-only'];
  await post('push', { email: 'owner@example.test', deviceToken: ownerToken, settings });

  const forged = 'ab'.repeat(32);
  const pulled = await post('pull', { email: 'owner@example.test', deviceToken: forged });
  assert.equal(pulled.status, 401);
  const pushed = await post('push', {
    email: 'owner@example.test',
    deviceToken: forged,
    settings: { ...defaultFilterSettings(), excludeKeywords: ['hijack'] },
  });
  assert.equal(pushed.status, 401);
  const verify = await post('pull', { email: 'owner@example.test', deviceToken: ownerToken });
  assert.deepEqual(verify.data.settings.excludeKeywords, ['owner-only']);

  await post('request', { email: 'other@example.test' });
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /other@example\.test|mckinsey-sync\/confirm/);
  const otherConfirm = await getConfirm(
    `https://example.test/api/mckinsey-sync/confirm?token=${confirmTokenFrom(sent[1])}`,
  );
  const otherToken = deviceTokenFrom(otherConfirm.body);
  const otherPull = await post('pull', { email: 'other@example.test', deviceToken: otherToken });
  assert.equal(otherPull.data.settings, null);
  const ownerStill = await post('pull', { email: 'owner@example.test', deviceToken: ownerToken });
  assert.deepEqual(ownerStill.data.settings.excludeKeywords, ['owner-only']);
});
