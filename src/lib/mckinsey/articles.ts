// Candidate pool for the McKinsey filter page.
//
// Source is the public insights RSS. The pool keeps articles from the last
// 14 days and drops podcast URL paths and test pages. McKinsey on Books
// stays in the pool; the list sorts those interviews after other articles.
// Section membership is the URL path, not RSS <category> tags.

import type { SectionedArticle } from './filters';

export const RSS_URL = 'https://www.mckinsey.com/insights/rss';
export const POOL_WINDOW_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
};

export interface CandidateArticle extends SectionedArticle {
  id: string;
  /** Feed summary. Empty when the RSS item has no description. */
  description: string;
}

export interface ParsedRssItem extends CandidateArticle {
  published: string;
  podcast: boolean;
  test: boolean;
  /** Null when the RSS date could not be read. Those items never enter the pool. */
  publishedDate: string | null;
}

function decodeXml(value: string): string {
  const unwrapped = value.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1');
  return unwrapped
    .replace(/&#(\d+);/g, (_, digits: string) => String.fromCodePoint(Number(digits)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(
      /&([a-z]+);/gi,
      (entity, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? entity,
    );
}

function tagText(block: string, name: string): string {
  const match = block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  if (!match) return '';
  return decodeXml(match[1])
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parsePublishedDate(raw: string): string | null {
  const match = raw.match(/(\d{1,2})\s+([A-Za-z]{3,})\s+(\d{4})/);
  if (!match) return null;
  const day = Number(match[1]);
  const month = MONTHS[match[2].slice(0, 3).toLowerCase()];
  const year = Number(match[3]);
  if (!month || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Inclusive of the UTC calendar day `POOL_WINDOW_DAYS` before today, and of tomorrow. */
export function isInWindow(published: string, now: Date): boolean {
  const publishedMs = Date.parse(`${published}T00:00:00Z`);
  if (Number.isNaN(publishedMs)) return false;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const oldest = today - POOL_WINDOW_DAYS * DAY_MS;
  return publishedMs >= oldest && publishedMs <= today + DAY_MS;
}

export function classifyUrl(url: string): {
  capability: string | null;
  industry: string | null;
  book: boolean;
  podcast: boolean;
  test: boolean;
  allowedHost: boolean;
} {
  const empty = {
    capability: null,
    industry: null,
    book: false,
    podcast: false,
    test: false,
    allowedHost: false,
  };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return empty;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (host !== 'mckinsey.com') return empty;
  const parts = parsed.pathname
    .split('/')
    .filter(Boolean)
    .map((part) => part.toLowerCase());
  const capability = parts[0] === 'capabilities' ? parts[1] || null : null;
  const industry = parts[0] === 'industries' ? parts[1] || null : null;
  const book = parts.includes('mckinsey-on-books');
  const podcast =
    parts.includes('podcasts-and-videos') || parts.includes('future-of-asia-podcasts');
  const test = parts.some(
    (part) =>
      part.endsWith('--test') ||
      part.includes('testing-article') ||
      part.includes('product-testing') ||
      part.includes('hidden-from-search'),
  );
  return { capability, industry, book, podcast, test, allowedHost: true };
}

export function parseRssItems(xml: string): ParsedRssItem[] {
  const items: ParsedRssItem[] = [];
  const seen = new Set<string>();
  for (const block of xml.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) ?? []) {
    const url = tagText(block, 'link');
    const title = tagText(block, 'title');
    if (!url || !title || seen.has(url)) continue;
    const classified = classifyUrl(url);
    if (!classified.allowedHost) continue;
    seen.add(url);
    const guid = tagText(block, 'guid');
    const publishedDate = parsePublishedDate(tagText(block, 'pubDate'));
    items.push({
      id: guid || url,
      title,
      url,
      description: tagText(block, 'description'),
      published: publishedDate ?? '',
      publishedDate,
      capability: classified.capability,
      industry: classified.industry,
      book: classified.book,
      podcast: classified.podcast,
      test: classified.test,
    });
  }
  return items;
}

export function selectCandidatePool(
  items: readonly ParsedRssItem[],
  now: Date,
): CandidateArticle[] {
  const pool: CandidateArticle[] = [];
  for (const item of items) {
    if (item.podcast || item.test || !item.publishedDate) continue;
    if (!isInWindow(item.publishedDate, now)) continue;
    pool.push({
      id: item.id,
      title: item.title,
      url: item.url,
      description: item.description,
      published: item.publishedDate,
      capability: item.capability,
      industry: item.industry,
      book: item.book,
    });
  }
  return pool;
}

export function buildCandidatePool(xml: string, now: Date): CandidateArticle[] {
  return selectCandidatePool(parseRssItems(xml), now);
}
