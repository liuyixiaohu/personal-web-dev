// Read and Ignore records for the McKinsey article list.
// A marked article leaves the current list and stays under Handled while it
// is still inside the 14-day pool. The record is the title, link, date, and
// feed summary, so another confirmed browser can show and restore it.

import { isInWindow } from './articles.ts';

export type ArticleDecisionStatus = 'read' | 'ignored';

export interface ArticleSnapshot {
  id: string;
  title: string;
  url: string;
  published: string;
  description: string;
  capability: string | null;
  industry: string | null;
  book: boolean;
}

export interface ArticleDecision {
  status: ArticleDecisionStatus;
  at: string;
  article: ArticleSnapshot;
}

const MAX_DECISIONS = 200;
const MAX_ID = 200;
const MAX_TITLE = 300;
const MAX_DESCRIPTION = 1000;
const MAX_URL = 500;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function cleanText(value: string, max: number): string {
  return value
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export function snapshotArticle(article: {
  id: string;
  title: string;
  url: string;
  published: string;
  description?: string;
  capability: string | null;
  industry: string | null;
  book: boolean;
}): ArticleSnapshot {
  return {
    id: article.id.slice(0, MAX_ID),
    title: cleanText(article.title, MAX_TITLE),
    url: article.url.slice(0, MAX_URL),
    published: article.published,
    description: cleanText(article.description ?? '', MAX_DESCRIPTION),
    capability: article.capability,
    industry: article.industry,
    book: article.book,
  };
}

function parseSlug(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > 80 || !SLUG.test(value)) return undefined;
  return value;
}

function parseSnapshot(id: string, value: unknown): ArticleSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const article = value as Record<string, unknown>;
  if (
    article.id !== id ||
    typeof article.id !== 'string' ||
    !article.id ||
    article.id.length > MAX_ID
  ) {
    return null;
  }
  if (typeof article.title !== 'string') return null;
  const title = article.title.replace(/\s+/g, ' ').trim();
  if (!title || title.length > MAX_TITLE) return null;
  if (typeof article.url !== 'string' || article.url.length > MAX_URL) return null;
  let parsed: URL;
  try {
    parsed = new URL(article.url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (parsed.protocol !== 'https:' || host !== 'mckinsey.com') return null;
  if (typeof article.published !== 'string' || !DATE.test(article.published)) return null;
  if (typeof article.description !== 'string' || article.description.length > MAX_DESCRIPTION)
    return null;
  if (/[\u0000-\u001f]/.test(article.description) || /[\u0000-\u001f]/.test(title)) return null;
  const capability = parseSlug(article.capability);
  const industry = parseSlug(article.industry);
  if (capability === undefined || industry === undefined) return null;
  if (typeof article.book !== 'boolean') return null;
  return {
    id: article.id,
    title,
    url: article.url,
    published: article.published,
    description: article.description,
    capability,
    industry,
    book: article.book,
  };
}

/** Missing decisions are an empty record, so an older filter save still loads. */
export function parseDecisions(value: unknown): Record<string, ArticleDecision> | null {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_DECISIONS) return null;
  const decisions: Record<string, ArticleDecision> = {};
  for (const [id, raw] of entries.sort((left, right) => left[0].localeCompare(right[0]))) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const record = raw as Record<string, unknown>;
    if (record.status !== 'read' && record.status !== 'ignored') return null;
    if (typeof record.at !== 'string' || Number.isNaN(Date.parse(record.at))) return null;
    const article = parseSnapshot(id, record.article);
    if (!article) return null;
    decisions[id] = { status: record.status, at: record.at, article };
  }
  return decisions;
}

/**
 * Drop a record once the article can no longer appear in the 14-day list.
 * An article still present in the live feed stays, even if its saved date
 * is older.
 */
export function pruneDecisions(
  decisions: Record<string, ArticleDecision>,
  now: Date,
  liveIds?: ReadonlySet<string>,
): Record<string, ArticleDecision> {
  const out: Record<string, ArticleDecision> = {};
  for (const [id, decision] of Object.entries(decisions)) {
    if (liveIds?.has(id) || isInWindow(decision.article.published, now)) {
      out[id] = decision;
    }
  }
  return out;
}
