// McKinsey recommendation filters.
//
// An article is dropped when its URL industry section is excluded or its URL
// capability section is excluded. Membership comes from the URL path
// (`/industries/<slug>/` or `/capabilities/<slug>/`), never from category tags
// or words in the title or body.
//
// Exclusion is the only stored choice. Every other section is kept, including
// sections that were not named one by one and sections McKinsey adds later.

export type SectionKind = 'industry' | 'capability';
export type SectionDecision = 'excluded' | 'kept';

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
  excludedCapabilities: string[];
  excludeKeywords: string[];
}

export interface CatalogSection {
  slug: string;
  label: string;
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

/** Industries, in review order. Slugs are the mckinsey.com path segments. */
export const INDUSTRY_CATALOG: readonly CatalogSection[] = [
  { slug: 'life-sciences', label: 'Life sciences' },
  { slug: 'aerospace-and-defense', label: 'Aerospace and defense' },
  { slug: 'chemicals', label: 'Chemicals' },
  { slug: 'metals-and-mining', label: 'Metals and mining' },
  { slug: 'public-sector', label: 'Public sector' },
  { slug: 'social-sector', label: 'Social sector' },
  { slug: 'semiconductors', label: 'Semiconductors' },
  { slug: 'automotive-and-assembly', label: 'Automotive and assembly' },
  { slug: 'industrials', label: 'Industrials' },
  {
    slug: 'engineering-construction-and-building-materials',
    label: 'Engineering, construction and building materials',
  },
  { slug: 'private-capital', label: 'Private capital' },
  { slug: 'travel', label: 'Travel' },
  { slug: 'packaging-and-paper', label: 'Packaging and paper' },
  { slug: 'retail', label: 'Retail' },
  { slug: 'financial-services', label: 'Financial services' },
  { slug: 'consumer-packaged-goods', label: 'Consumer packaged goods' },
  { slug: 'healthcare', label: 'Healthcare' },
  {
    slug: 'technology-media-and-telecommunications',
    label: 'Technology, media and telecommunications',
  },
];

/**
 * Capability URL sections (职能栏目). Not the RSS category tags.
 * Mergers and acquisitions is `m-and-a` on mckinsey.com.
 */
export const CAPABILITY_CATALOG: readonly CatalogSection[] = [
  { slug: 'sustainability', label: 'Sustainability' },
  { slug: 'geopolitics', label: 'Geopolitics' },
  { slug: 'people-and-organization', label: 'People and organization' },
  { slug: 'risk-and-resilience', label: 'Risk and resilience' },
  { slug: 'business-building', label: 'Business building' },
  { slug: 'm-and-a', label: 'Mergers and acquisitions' },
  { slug: 'strategy-and-corporate-finance', label: 'Strategy and corporate finance' },
  { slug: 'operations', label: 'Operations' },
  { slug: 'growth-marketing-and-sales', label: 'Growth, marketing and sales' },
  { slug: 'quantumblack', label: 'QuantumBlack' },
  { slug: 'tech-and-ai', label: 'Tech and AI' },
];

export const DEFAULT_EXCLUDED_INDUSTRIES = [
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
] as const;

export const DEFAULT_EXCLUDED_CAPABILITIES = ['sustainability', 'geopolitics'] as const;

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

export function defaultFilterSettings(): MckinseyFilterSettings {
  return {
    excludedIndustries: [...DEFAULT_EXCLUDED_INDUSTRIES],
    excludedCapabilities: [...DEFAULT_EXCLUDED_CAPABILITIES],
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

/**
 * Returns null when the payload is not a valid filter record.
 * Older saves may include kept-section lists. Those lists are ignored:
 * a section is kept whenever it is absent from the excluded list.
 */
export function parseFilterSettings(value: unknown): MckinseyFilterSettings | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const excludedIndustries = parseSlugList(record.excludedIndustries);
  const excludedCapabilities = parseSlugList(record.excludedCapabilities);
  const excludeKeywords = parseKeywords(record.excludeKeywords);
  if (!excludedIndustries || !excludedCapabilities || !excludeKeywords) return null;
  return { excludedIndustries, excludedCapabilities, excludeKeywords };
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

export function sectionDecision(slug: string, excluded: readonly string[]): SectionDecision {
  return excluded.includes(slug) ? 'excluded' : 'kept';
}

export function decisionName(decision: SectionDecision): string {
  return decision === 'excluded' ? 'Excluded' : 'Kept';
}

/** Click swaps excluded and kept. Kept is every section that is not excluded. */
export function toggleSection(
  settings: MckinseyFilterSettings,
  kind: SectionKind,
  slug: string,
): MckinseyFilterSettings {
  const key = kind === 'industry' ? 'excludedIndustries' : 'excludedCapabilities';
  const current = settings[key];
  const nextList = current.includes(slug)
    ? current.filter((item) => item !== slug)
    : [...current, slug];
  return { ...settings, [key]: nextList };
}

export function sectionsFor(
  kind: SectionKind,
  settings: MckinseyFilterSettings,
  articles: readonly { capability: string | null; industry: string | null }[],
): VisibleSection[] {
  const catalog = kind === 'industry' ? INDUSTRY_CATALOG : CAPABILITY_CATALOG;
  const excluded =
    kind === 'industry' ? settings.excludedIndustries : settings.excludedCapabilities;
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
    decision: sectionDecision(slug, excluded),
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
 * Exclusion only. A kept section does not rescue an article whose other URL
 * section is excluded.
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
    const decision = sectionDecision(article.industry, settings.excludedIndustries);
    return `${sectionLabel(article.industry)} · ${decisionName(decision).toLowerCase()}`;
  }
  if (article.capability) {
    const decision = sectionDecision(article.capability, settings.excludedCapabilities);
    return `${sectionLabel(article.capability)} · ${decisionName(decision).toLowerCase()}`;
  }
  return otherSectionLabel(article.url);
}
