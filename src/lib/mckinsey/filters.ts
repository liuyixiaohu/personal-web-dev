// McKinsey recommendation filters.
//
// An article is dropped when its URL industry section is excluded or its URL
// capability section is excluded. Membership comes from the URL path
// (`/industries/<slug>/` or `/capabilities/<slug>/`), never from category tags
// or words in the title or body.
//
// A section that is in neither list is undecided. Undecided is not a keep:
// the article stays only because nothing has excluded it. A section that
// appears later is undecided too, so a new category is not auto-excluded.

export type SectionKind = 'industry' | 'capability';
export type SectionDecision = 'excluded' | 'kept' | 'undecided';

export interface SectionedArticle {
  title: string;
  url: string;
  published: string;
  capability: string | null;
  industry: string | null;
  book: boolean;
}

export interface MckinseyFilterSettings {
  excludedIndustries: string[];
  keptIndustries: string[];
  excludedCapabilities: string[];
  keptCapabilities: string[];
  excludeKeywords: string[];
}

export interface CatalogSection {
  slug: string;
  label: string;
  initial: SectionDecision;
}

export interface VisibleSection {
  slug: string;
  label: string;
  decision: SectionDecision;
  count: number;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_LIST = 100;
const MAX_SLUG = 80;
const MAX_KEYWORD = 80;

/** Industries, in the order Kun reviewed them. Slugs are the mckinsey.com path segments. */
export const INDUSTRY_CATALOG: readonly CatalogSection[] = [
  { slug: 'life-sciences', label: 'Life sciences', initial: 'excluded' },
  { slug: 'aerospace-and-defense', label: 'Aerospace and defense', initial: 'excluded' },
  { slug: 'chemicals', label: 'Chemicals', initial: 'excluded' },
  { slug: 'metals-and-mining', label: 'Metals and mining', initial: 'excluded' },
  { slug: 'public-sector', label: 'Public sector', initial: 'excluded' },
  { slug: 'social-sector', label: 'Social sector', initial: 'excluded' },
  { slug: 'semiconductors', label: 'Semiconductors', initial: 'excluded' },
  { slug: 'automotive-and-assembly', label: 'Automotive and assembly', initial: 'excluded' },
  { slug: 'industrials', label: 'Industrials', initial: 'excluded' },
  {
    slug: 'engineering-construction-and-building-materials',
    label: 'Engineering, construction and building materials',
    initial: 'excluded',
  },
  { slug: 'private-capital', label: 'Private capital', initial: 'kept' },
  { slug: 'travel', label: 'Travel', initial: 'kept' },
  { slug: 'packaging-and-paper', label: 'Packaging and paper', initial: 'kept' },
  { slug: 'retail', label: 'Retail', initial: 'kept' },
  { slug: 'financial-services', label: 'Financial services', initial: 'undecided' },
  { slug: 'consumer-packaged-goods', label: 'Consumer packaged goods', initial: 'undecided' },
  { slug: 'healthcare', label: 'Healthcare', initial: 'undecided' },
  {
    slug: 'technology-media-and-telecommunications',
    label: 'Technology, media and telecommunications',
    initial: 'undecided',
  },
];

/** Capability URL sections (职能栏目). Not the RSS category tags. */
export const CAPABILITY_CATALOG: readonly CatalogSection[] = [
  { slug: 'sustainability', label: 'Sustainability', initial: 'excluded' },
  { slug: 'geopolitics', label: 'Geopolitics', initial: 'excluded' },
  { slug: 'people-and-organization', label: 'People and organization', initial: 'kept' },
  { slug: 'risk-and-resilience', label: 'Risk and resilience', initial: 'kept' },
  { slug: 'business-building', label: 'Business building', initial: 'kept' },
  { slug: 'm-and-a', label: 'Mergers and acquisitions', initial: 'kept' },
  {
    slug: 'strategy-and-corporate-finance',
    label: 'Strategy and corporate finance',
    initial: 'undecided',
  },
  { slug: 'operations', label: 'Operations', initial: 'undecided' },
  {
    slug: 'growth-marketing-and-sales',
    label: 'Growth, marketing and sales',
    initial: 'undecided',
  },
  { slug: 'quantumblack', label: 'QuantumBlack', initial: 'undecided' },
  { slug: 'tech-and-ai', label: 'Tech and AI', initial: 'undecided' },
];

const LABEL_BY_SLUG = new Map(
  [...INDUSTRY_CATALOG, ...CAPABILITY_CATALOG].map((section) => [section.slug, section.label]),
);

const ROOT_LABELS: Record<string, string> = {
  'featured-insights': 'Featured insights',
  mgi: 'McKinsey Global Institute',
  uk: 'United Kingdom',
  au: 'Australia',
  quarterly: 'McKinsey Quarterly',
  mhi: 'McKinsey Health Institute',
  fi: 'Finland',
  'institute-for-economic-mobility': 'Institute for Economic Mobility',
  'our-people': 'Our people',
};

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values)].sort();
}

function slugsFrom(catalog: readonly CatalogSection[], initial: SectionDecision): string[] {
  return catalog.filter((section) => section.initial === initial).map((section) => section.slug);
}

export function defaultFilterSettings(): MckinseyFilterSettings {
  return {
    excludedIndustries: slugsFrom(INDUSTRY_CATALOG, 'excluded'),
    keptIndustries: slugsFrom(INDUSTRY_CATALOG, 'kept'),
    excludedCapabilities: slugsFrom(CAPABILITY_CATALOG, 'excluded'),
    keptCapabilities: slugsFrom(CAPABILITY_CATALOG, 'kept'),
    excludeKeywords: [],
  };
}

function parseSlugList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_LIST) return null;
  const slugs: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.length > MAX_SLUG || !SLUG.test(item)) return null;
    slugs.push(item);
  }
  return uniqueSorted(slugs);
}

function parseKeywords(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_LIST) return null;
  const keywords: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return null;
    const keyword = item.trim().toLowerCase();
    if (!keyword || keyword.length > MAX_KEYWORD || /[\u0000-\u001f]/.test(keyword)) return null;
    keywords.push(keyword);
  }
  return uniqueSorted(keywords);
}

function overlaps(left: string[], right: string[]): boolean {
  const rightSet = new Set(right);
  return left.some((slug) => rightSet.has(slug));
}

/** Returns null when the payload is not a valid filter record. */
export function parseFilterSettings(value: unknown): MckinseyFilterSettings | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const excludedIndustries = parseSlugList(record.excludedIndustries);
  const keptIndustries = parseSlugList(record.keptIndustries);
  const excludedCapabilities = parseSlugList(record.excludedCapabilities);
  const keptCapabilities = parseSlugList(record.keptCapabilities);
  const excludeKeywords = parseKeywords(record.excludeKeywords);
  if (
    !excludedIndustries ||
    !keptIndustries ||
    !excludedCapabilities ||
    !keptCapabilities ||
    !excludeKeywords
  ) {
    return null;
  }
  if (overlaps(excludedIndustries, keptIndustries)) return null;
  if (overlaps(excludedCapabilities, keptCapabilities)) return null;
  return {
    excludedIndustries,
    keptIndustries,
    excludedCapabilities,
    keptCapabilities,
    excludeKeywords,
  };
}

export function canonicalFilterJSON(settings: MckinseyFilterSettings): string {
  const parsed = parseFilterSettings(settings);
  return JSON.stringify(parsed ?? defaultFilterSettings());
}

export function sectionLabel(slug: string): string {
  const known = LABEL_BY_SLUG.get(slug);
  if (known) return known;
  return slug
    .split('-')
    .map((word) =>
      word === 'and' || word === 'or' ? word : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(' ');
}

export function sectionDecision(
  slug: string,
  excluded: readonly string[],
  kept: readonly string[],
): SectionDecision {
  if (excluded.includes(slug)) return 'excluded';
  if (kept.includes(slug)) return 'kept';
  return 'undecided';
}

export function decisionName(decision: SectionDecision): string {
  if (decision === 'excluded') return 'Excluded';
  if (decision === 'kept') return 'Kept';
  return 'Not yet chosen';
}

export function nextDecision(decision: SectionDecision): SectionDecision {
  if (decision === 'undecided') return 'excluded';
  if (decision === 'excluded') return 'kept';
  return 'undecided';
}

export function withDecision(
  settings: MckinseyFilterSettings,
  kind: SectionKind,
  slug: string,
  decision: SectionDecision,
): MckinseyFilterSettings {
  const next: MckinseyFilterSettings = {
    excludedIndustries: settings.excludedIndustries.filter(
      (item) => !(kind === 'industry' && item === slug),
    ),
    keptIndustries: settings.keptIndustries.filter(
      (item) => !(kind === 'industry' && item === slug),
    ),
    excludedCapabilities: settings.excludedCapabilities.filter(
      (item) => !(kind === 'capability' && item === slug),
    ),
    keptCapabilities: settings.keptCapabilities.filter(
      (item) => !(kind === 'capability' && item === slug),
    ),
    excludeKeywords: settings.excludeKeywords,
  };
  if (decision === 'undecided') return next;
  if (kind === 'industry') {
    if (decision === 'excluded') next.excludedIndustries = [...next.excludedIndustries, slug];
    else next.keptIndustries = [...next.keptIndustries, slug];
  } else if (decision === 'excluded') {
    next.excludedCapabilities = [...next.excludedCapabilities, slug];
  } else {
    next.keptCapabilities = [...next.keptCapabilities, slug];
  }
  return next;
}

export function sectionsFor(
  kind: SectionKind,
  settings: MckinseyFilterSettings,
  articles: readonly { capability: string | null; industry: string | null }[],
): VisibleSection[] {
  const catalog = kind === 'industry' ? INDUSTRY_CATALOG : CAPABILITY_CATALOG;
  const excluded =
    kind === 'industry' ? settings.excludedIndustries : settings.excludedCapabilities;
  const kept = kind === 'industry' ? settings.keptIndustries : settings.keptCapabilities;
  const slugs = catalog.map((section) => section.slug);
  const seen = new Set(slugs);
  const extra = new Set<string>();
  for (const article of articles) {
    const slug = kind === 'industry' ? article.industry : article.capability;
    if (slug && !seen.has(slug)) extra.add(slug);
  }
  for (const slug of [...extra].sort()) slugs.push(slug);
  return slugs.map((slug) => ({
    slug,
    label: sectionLabel(slug),
    decision: sectionDecision(slug, excluded, kept),
    count: articles.filter(
      (article) => (kind === 'industry' ? article.industry : article.capability) === slug,
    ).length,
  }));
}

/** Title keywords only. The article body and the RSS description are not compared. */
export function titleExcluded(title: string, keywords: readonly string[]): boolean {
  if (keywords.length === 0) return false;
  const haystack = title.toLowerCase();
  return keywords.some((keyword) => keyword.length > 0 && haystack.includes(keyword));
}

/**
 * Exclusion, not an allowlist. A kept section does not rescue an article whose
 * other URL section is excluded. An undecided section does not exclude.
 */
export function articleVisible(
  article: { title: string; capability: string | null; industry: string | null },
  settings: MckinseyFilterSettings,
): boolean {
  if (article.industry && settings.excludedIndustries.includes(article.industry)) return false;
  if (article.capability && settings.excludedCapabilities.includes(article.capability))
    return false;
  if (titleExcluded(article.title, settings.excludeKeywords)) return false;
  return true;
}

/** Ordinary articles first, newest first. McKinsey on Books interviews follow. */
export function sortArticles<T extends SectionedArticle>(articles: readonly T[]): T[] {
  return [...articles].sort((a, b) => {
    if (a.book !== b.book) return a.book ? 1 : -1;
    if (a.published !== b.published) return a.published < b.published ? 1 : -1;
    return a.title.localeCompare(b.title);
  });
}

export function otherSectionLabel(url: string): string {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    if (parts.includes('mckinsey-on-books')) return 'McKinsey on Books';
    const root = (parts[0] || '').toLowerCase();
    return ROOT_LABELS[root] || sectionLabel(root || 'other');
  } catch {
    return 'Other';
  }
}

export function articleMeta(article: SectionedArticle, settings: MckinseyFilterSettings): string {
  if (article.book) return 'Interview';
  if (article.industry) {
    const decision = sectionDecision(
      article.industry,
      settings.excludedIndustries,
      settings.keptIndustries,
    );
    return `${sectionLabel(article.industry)} · ${decisionName(decision).toLowerCase()}`;
  }
  if (article.capability) {
    const decision = sectionDecision(
      article.capability,
      settings.excludedCapabilities,
      settings.keptCapabilities,
    );
    return `${sectionLabel(article.capability)} · ${decisionName(decision).toLowerCase()}`;
  }
  return otherSectionLabel(article.url);
}
