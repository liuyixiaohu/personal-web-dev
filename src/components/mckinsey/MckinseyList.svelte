<script lang="ts">
  import { onMount } from 'svelte';
  import Popup from '../Popup.svelte';
  import {
    articleMeta,
    articleVisible,
    canonicalFilterJSON,
    defaultFilterSettings,
    parseFilterSettings,
    sectionsFor,
    sortArticles,
    toggleSection,
    type MckinseyFilterSettings,
    type SectionKind,
  } from '../../lib/mckinsey/filters';
  import type { CandidateArticle } from '../../lib/mckinsey/articles';
  import {
    pruneDecisions,
    snapshotArticle,
    type ArticleDecision,
    type ArticleDecisionStatus,
  } from '../../lib/mckinsey/decisions';
  import MckinseyEmailSync from './MckinseyEmailSync.svelte';
  import MckinseyFilters from './MckinseyFilters.svelte';
  import { FILTERS_STORAGE_KEY } from './emailSyncUtils';
  import { createMckinseySync } from './useMckinseySync.svelte';
  import '../../styles/filters.css';

  let articles = $state<CandidateArticle[]>([]);
  let fetchedAt = $state('');
  let loading = $state(true);
  let error = $state(false);
  let settings = $state<MckinseyFilterSettings>(loadSettings());
  let excludePopupOpen = $state(false);
  let mode = $state<'current' | 'handled'>('current');
  let handledReason = $state<'all' | ArticleDecisionStatus>('all');

  function loadSettings(): MckinseyFilterSettings {
    try {
      const raw = localStorage.getItem(FILTERS_STORAGE_KEY);
      if (!raw) return defaultFilterSettings();
      return parseFilterSettings(JSON.parse(raw)) ?? defaultFilterSettings();
    } catch {
      return defaultFilterSettings();
    }
  }

  function currentSettings(): MckinseyFilterSettings {
    return (
      parseFilterSettings(JSON.parse(canonicalFilterJSON(settings))) ?? defaultFilterSettings()
    );
  }

  function applySettings(next: MckinseyFilterSettings): string {
    const parsed = parseFilterSettings(next) ?? defaultFilterSettings();
    settings = parsed;
    return canonicalFilterJSON(parsed);
  }

  const sync = createMckinseySync({ currentSettings, applySettings });

  $effect(() => {
    try {
      localStorage.setItem(FILTERS_STORAGE_KEY, canonicalFilterJSON(settings));
    } catch (storageError) {
      console.error('Unable to save McKinsey filters locally:', storageError);
    }
  });

  onMount(async () => {
    sync.refreshFromStorage();
    try {
      const response = await fetch('/api/mckinsey/articles', { cache: 'no-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as {
        fetched_at?: string;
        articles?: CandidateArticle[];
      };
      articles = Array.isArray(data.articles) ? data.articles : [];
      fetchedAt = data.fetched_at || '';
    } catch (fetchError) {
      error = true;
      console.error('Failed to load McKinsey articles:', fetchError);
    } finally {
      loading = false;
    }
  });

  let liveIds = $derived(new Set(articles.map((article) => article.id)));
  let activeDecisions = $derived(
    pruneDecisions(settings.decisions, new Date(), loading ? undefined : liveIds),
  );
  let currentArticles = $derived(articles.filter((article) => !(article.id in activeDecisions)));
  let handledArticles = $derived.by(() => {
    const live = new Map(articles.map((article) => [article.id, article]));
    const list: { article: CandidateArticle; decision: ArticleDecision }[] = [];
    for (const decision of Object.values(activeDecisions)) {
      if (handledReason !== 'all' && decision.status !== handledReason) continue;
      const current = live.get(decision.article.id);
      list.push({
        article: current ?? { ...decision.article },
        decision,
      });
    }
    return list;
  });
  let handledCounts = $derived.by(() => {
    let read = 0;
    let ignored = 0;
    for (const decision of Object.values(activeDecisions)) {
      if (decision.status === 'read') read += 1;
      else ignored += 1;
    }
    return { read, ignored };
  });
  let modePool = $derived(
    mode === 'current' ? currentArticles : handledArticles.map((item) => item.article),
  );
  let industries = $derived(sectionsFor('industry', settings, modePool));
  let capabilities = $derived(sectionsFor('capability', settings, modePool));
  let visibleArticles = $derived(
    sortArticles(modePool.filter((article) => articleVisible(article, settings))),
  );
  let decisionById = $derived.by(() => {
    const byId = new Map<string, ArticleDecision>();
    if (mode === 'handled') {
      for (const item of handledArticles) byId.set(item.article.id, item.decision);
    }
    return byId;
  });
  let hiddenCount = $derived(modePool.length - visibleArticles.length);

  $effect(() => {
    if (loading) return;
    const pruned = pruneDecisions(settings.decisions, new Date(), liveIds);
    if (JSON.stringify(pruned) !== JSON.stringify(settings.decisions)) {
      settings = { ...settings, decisions: pruned };
    }
  });

  function remember(article: CandidateArticle, status: ArticleDecisionStatus) {
    settings = {
      ...settings,
      decisions: {
        ...settings.decisions,
        [article.id]: {
          status,
          at: new Date().toISOString(),
          article: snapshotArticle(article),
        },
      },
    };
  }

  function restore(id: string) {
    if (!(id in settings.decisions)) return;
    const next = { ...settings.decisions };
    delete next[id];
    settings = { ...settings, decisions: next };
  }

  function toggle(kind: SectionKind, slug: string) {
    const known = (kind === 'industry' ? industries : capabilities).map((section) => section.slug);
    settings = toggleSection(settings, kind, slug, known);
  }

  function formatPublished(isoDate: string): string {
    const [year, month, day] = isoDate.split('-').map(Number);
    const date = new Date(Date.UTC(year, (month || 1) - 1, day || 1));
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }

  function formatFetchedAt(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }
</script>

<div class="article-list">
  <header class="article-header">
    <div class="article-title-row">
      <h2 class="article-title">McKinsey article recommendations</h2>
    </div>
  </header>

  <div class="article-meta-bar">
    <span class="article-updated">
      {#if fetchedAt}
        Feed checked {formatFetchedAt(fetchedAt)}. Last 14 days.
      {:else}
        Last 14 days.
      {/if}
    </span>
    <p class="sync-hint">
      {#if sync.connected}
        Your filters and read or ignored articles stay in sync across confirmed browsers for this
        email.
      {:else}
        Keep these filters, and articles you mark read or ignored, on your other devices.
      {/if}
      <MckinseyEmailSync
        email={sync.email}
        connected={sync.connected}
        syncedAt={sync.syncedAt}
        status={sync.status}
        error={sync.error}
        onRequestConfirmation={sync.requestConfirmation}
        onDisconnect={sync.disconnect}
      />
    </p>
  </div>

  <div class="filter-row">
    <button
      type="button"
      class="pill"
      class:pill--active={mode === 'current'}
      aria-pressed={mode === 'current'}
      onclick={() => (mode = 'current')}
    >
      Current <span class="pill-count">({currentArticles.length})</span>
    </button>
    <button
      type="button"
      class="pill"
      class:pill--active={mode === 'handled'}
      aria-pressed={mode === 'handled'}
      onclick={() => (mode = 'handled')}
    >
      Handled <span class="pill-count">({handledCounts.read + handledCounts.ignored})</span>
    </button>
  </div>
  {#if mode === 'handled'}
    <div class="filter-row">
      <button
        type="button"
        class="pill"
        class:pill--active={handledReason === 'all'}
        aria-pressed={handledReason === 'all'}
        onclick={() => (handledReason = 'all')}
      >
        All <span class="pill-count">({handledCounts.read + handledCounts.ignored})</span>
      </button>
      <button
        type="button"
        class="pill"
        class:pill--active={handledReason === 'read'}
        aria-pressed={handledReason === 'read'}
        onclick={() => (handledReason = 'read')}
      >
        Read <span class="pill-count">({handledCounts.read})</span>
      </button>
      <button
        type="button"
        class="pill"
        class:pill--active={handledReason === 'ignored'}
        aria-pressed={handledReason === 'ignored'}
        onclick={() => (handledReason = 'ignored')}
      >
        Ignored <span class="pill-count">({handledCounts.ignored})</span>
      </button>
    </div>
    <p class="article-handled-note">
      Read and ignored articles stay here while they are in the last 14 days. After that the record
      is deleted.
    </p>
  {/if}

  <MckinseyFilters
    {industries}
    {capabilities}
    excludeKeywords={settings.excludeKeywords}
    onToggle={toggle}
    onAddExclude={(keyword) => {
      settings = { ...settings, excludeKeywords: [...settings.excludeKeywords, keyword] };
    }}
  />

  {#if loading}
    <p class="article-status">Loading articles...</p>
  {:else if error}
    <p class="article-status article-status--error">
      Unable to load articles right now. Your filter choices are still saved on this device.
    </p>
  {:else}
    <div class="article-count">
      <span>
        {#if visibleArticles.length !== modePool.length}
          {visibleArticles.length} / {modePool.length} articles
        {:else}
          {visibleArticles.length} articles
        {/if}
      </span>
      {#if settings.excludeKeywords.length > 0}
        <span class="why-wrap">
          <button
            type="button"
            class="why-btn"
            onclick={() => (excludePopupOpen = !excludePopupOpen)}
          >
            {settings.excludeKeywords.length} title {settings.excludeKeywords.length === 1
              ? 'keyword'
              : 'keywords'}
          </button>
          <Popup
            open={excludePopupOpen}
            title="Excluded title keywords"
            onClose={() => (excludePopupOpen = false)}
          >
            <div class="exclude-chips">
              {#each settings.excludeKeywords as keyword (keyword)}
                <span class="exclude-chip">
                  {keyword}
                  <button
                    type="button"
                    class="exclude-chip-remove"
                    aria-label="Remove {keyword}"
                    onclick={() => {
                      settings = {
                        ...settings,
                        excludeKeywords: settings.excludeKeywords.filter(
                          (item) => item !== keyword,
                        ),
                      };
                    }}
                  >
                    &times;
                  </button>
                </span>
              {/each}
            </div>
          </Popup>
        </span>
      {/if}
    </div>
    {#if hiddenCount > 0}
      <p class="article-handled-note">
        {hiddenCount}
        {hiddenCount === 1 ? 'article is' : 'articles are'} hidden.
      </p>
    {/if}

    {#if mode === 'handled' && handledCounts.read + handledCounts.ignored === 0}
      <p class="article-status">Nothing read or ignored in the last 14 days.</p>
    {:else if mode === 'current' && articles.length > 0 && currentArticles.length === 0}
      <p class="article-status">Everything in this feed is in Handled.</p>
    {:else if visibleArticles.length === 0}
      <p class="article-status">No articles match these filters.</p>
    {/if}

    <ul class="article-cards">
      {#each visibleArticles as article (article.id)}
        {@const decision = decisionById.get(article.id)}
        <li class="article-card list-row">
          <div class="article-actions">
            {#if decision}
              <span class="article-decision">
                {decision.status === 'read' ? 'Read' : 'Ignored'} · {formatFetchedAt(decision.at)}
              </span>
              <button type="button" class="article-action" onclick={() => restore(article.id)}>
                Restore
              </button>
            {:else}
              <button
                type="button"
                class="article-action"
                title="Mark as read and hide it from the list"
                onclick={() => remember(article, 'read')}
              >
                Read
              </button>
              <button
                type="button"
                class="article-action"
                title="Ignore this article and hide it from the list"
                onclick={() => remember(article, 'ignored')}
              >
                Ignore
              </button>
            {/if}
          </div>
          <a href={article.url} target="_blank" rel="noopener noreferrer" class="article-name">
            {article.title}
          </a>
          {#if article.description}
            <p class="article-summary">{article.description}</p>
          {/if}
          <p class="article-meta">
            {formatPublished(article.published)} · {articleMeta(article)}
          </p>
        </li>
      {/each}
    </ul>
  {/if}

  <section class="privacy-section">
    <h2 class="privacy-heading">Privacy</h2>
    <p class="privacy-desc">
      With no email, these filter choices and articles you mark read or ignored stay in this
      browser. To use them on another device, enter an email and open the confirmation link in that
      mailbox. Typing an email alone does not read or save anyone's filters. This page does not send
      recommendation email.
    </p>
    <a href="/mckinsey/privacy" class="privacy-link">Full privacy policy →</a>
  </section>
</div>

<style>
  .article-header {
    margin-bottom: var(--space-sm);
  }

  .article-title-row {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .article-title {
    font-size: var(--fs-xl);
    font-weight: 500;
    line-height: 1.05;
    color: var(--text);
    margin-bottom: var(--space-xs);
  }

  .article-meta-bar {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    font-size: var(--fs-xs);
    line-height: 1.5;
    color: var(--text-light);
    margin-bottom: var(--space-sm);
  }

  .sync-hint {
    margin: 0;
  }

  .article-handled-note {
    font-size: var(--fs-xs);
    color: var(--text-light);
    line-height: 1.5;
    margin: 0 0 var(--space-sm);
  }

  .why-wrap {
    position: relative;
    display: inline-block;
  }

  .why-btn {
    font-family: inherit;
    font-size: var(--fs-xs);
    line-height: 1.5;
    color: var(--text-light);
    background: none;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 0.1em 0.4em;
    cursor: pointer;
    white-space: nowrap;
    margin-left: 0.3em;
  }

  .why-btn:hover {
    border-color: rgba(0, 0, 0, 0.25);
    color: var(--text);
  }

  .article-count {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    font-size: var(--fs-xs);
    color: var(--text);
    font-weight: 500;
    line-height: 1.5;
    margin-top: var(--space-sm);
    margin-bottom: var(--space-xs);
    padding-bottom: var(--space-xs);
    border-bottom: 1px solid rgba(0, 0, 0, 0.08);
  }

  .article-status {
    font-size: var(--fs-xs);
    color: var(--text-light);
    line-height: 1.5;
    text-align: center;
    padding: var(--space-xl) 0;
  }

  .article-status--error {
    color: var(--color-pm);
  }

  .article-cards {
    list-style: none;
    padding: 0;
    margin: 0;
  }

  .article-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
    margin-bottom: 0.45rem;
  }

  .article-action {
    font-family: inherit;
    font-size: var(--fs-xs);
    color: var(--text);
    background: transparent;
    border: 1px solid var(--border);
    padding: 0.28em 0.7em;
    cursor: pointer;
    line-height: 1.4;
  }

  .article-action:hover {
    border-color: var(--text-light);
  }

  .article-decision {
    font-size: var(--fs-xs);
    color: var(--text-light);
    line-height: 1.4;
  }

  .article-summary {
    margin: 0.2rem 0 0;
    font-size: var(--fs-base);
    color: var(--text-light);
    line-height: 1.6;
  }

  .article-name {
    font-size: var(--fs-lg);
    font-weight: 500;
    color: var(--text);
    text-decoration: none;
    line-height: 1.3;
  }

  .article-name:hover {
    opacity: 0.6;
  }

  .article-meta {
    margin: 0.15rem 0 0;
    font-size: var(--fs-xs);
    color: var(--text-light);
    line-height: 1.5;
  }

  .privacy-section {
    border-top: 1px solid var(--border);
    padding-top: var(--space-lg);
    margin-top: var(--space-xl);
  }

  .privacy-heading {
    font-size: var(--fs-xs);
    font-weight: 500;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--text-light);
    line-height: 1.5;
    margin-bottom: var(--space-sm);
  }

  .privacy-desc {
    color: var(--text);
    line-height: 1.6;
    margin-bottom: var(--space-xs);
  }

  .privacy-link {
    color: var(--text);
    text-decoration: underline;
    text-underline-offset: 0.15em;
    font-weight: 400;
    font-size: var(--fs-base);
    line-height: 1.5;
  }

  .privacy-link:hover {
    opacity: 0.7;
  }
</style>
