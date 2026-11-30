import { decodeHtmlEntities as decodeJsonLdEntities } from '@/domain/jsonld';
import {
  BROWSER_USER_AGENT,
  DEFAULT_ACCEPT_LANGUAGE,
  readBoundedText,
  safeFetch,
} from '@/server/http/safeFetch';
import {
  getTheMealDbRecommendations,
  resetTheMealDbCacheForTests,
  searchTheMealDb,
} from './themealdb';

export type DiscoverCategorySlug =
  | 'gluten-free'
  | 'allergy-friendly'
  | 'quick-meals'
  | 'dessert'
  | 'weeknight-dinners'
  | 'high-protein'
  | 'vegetarian'
  | 'one-pot';

export type DiscoverProvider = 'searxng' | 'brave' | 'duckduckgo' | 'themealdb';

export interface DiscoverResultItem {
  title: string;
  url: string;
  normalizedUrl: string;
  domain: string;
  snippet: string;
  imageUrl?: string;
}

export interface DiscoverSection {
  id: DiscoverCategorySlug;
  title: string;
  query: string;
  items: DiscoverResultItem[];
}

export type DiscoverSearchOutcome =
  | {
      ok: true;
      provider: DiscoverProvider;
      cached: boolean;
      enriching?: boolean;
      items: DiscoverResultItem[];
      fallbackUsed?: boolean;
      fallbackReason?: string;
    }
  | {
      ok: false;
      errorCode: 'rate_limited' | 'upstream_error' | 'invalid_query';
      message: string;
    };

export type DiscoverRecommendationsOutcome =
  | {
      ok: true;
      provider: DiscoverProvider;
      cached: boolean;
      sections: DiscoverSection[];
      rateLimited?: boolean;
      fallbackUsed?: boolean;
      fallbackReason?: string;
      message?: string;
    }
  | {
      ok: false;
      errorCode: 'rate_limited' | 'upstream_error';
      message: string;
    };

export const DISCOVER_CATEGORY_QUERIES: Record<
  DiscoverCategorySlug,
  { label: string; query: string }
> = {
  'gluten-free': {
    label: 'Gluten-Free',
    query: 'easy gluten free dinner recipe',
  },
  'allergy-friendly': {
    label: 'Allergy-Friendly',
    query: 'allergy friendly dairy free nut free gluten free recipe',
  },
  'quick-meals': {
    label: 'Quick Meals',
    query: 'quick 20 minute meal recipe',
  },
  dessert: {
    label: 'Dessert',
    query: 'easy homemade dessert recipe',
  },
  'weeknight-dinners': {
    label: 'Weeknight Dinners',
    query: 'easy weeknight dinner recipe',
  },
  'high-protein': {
    label: 'High-Protein',
    query: 'high protein dinner recipe',
  },
  vegetarian: {
    label: 'Vegetarian',
    query: 'easy vegetarian dinner recipe',
  },
  'one-pot': {
    label: 'One-Pot',
    query: 'easy one pot dinner recipe',
  },
};

export const RECOMMENDATION_SHELVES: Array<{
  id: DiscoverCategorySlug;
  title: string;
  query: string;
}> = [
  {
    id: 'weeknight-dinners',
    title: 'Weeknight & Quick Meals',
    query: 'quick easy weeknight dinner recipe',
  },
  {
    id: 'gluten-free',
    title: 'Gluten-Free Favorites',
    query: 'popular gluten free dinner recipe',
  },
  {
    id: 'allergy-friendly',
    title: 'Allergy-Friendly Meals',
    query: 'allergy friendly dairy free nut free gluten free recipe',
  },
  {
    id: 'dessert',
    title: 'Easy Desserts',
    query: 'easy homemade dessert recipe',
  },
];

const BLOCKED_DOMAIN_PATTERNS: RegExp[] = [
  /(^|\.)pinterest\.[a-z.]+$/i,
  /(^|\.)pin\.it$/i,
  /(^|\.)reddit\.com$/i,
  /(^|\.)youtube\.com$/i,
  /(^|\.)youtu\.be$/i,
  /(^|\.)tiktok\.com$/i,
  /(^|\.)instagram\.com$/i,
  /(^|\.)facebook\.com$/i,
  /(^|\.)fb\.com$/i,
  /(^|\.)x\.com$/i,
  /(^|\.)twitter\.com$/i,
  /(^|\.)amazon\.[a-z.]+$/i,
  /(^|\.)walmart\.[a-z.]+$/i,
  /(^|\.)target\.[a-z.]+$/i,
  /(^|\.)ebay\.[a-z.]+$/i,
  /(^|\.)etsy\.com$/i,
  /(^|\.)doordash\.com$/i,
  /(^|\.)ubereats\.com$/i,
  /(^|\.)grubhub\.com$/i,
  /(^|\.)instacart\.com$/i,
  /(^|\.)merriam-webster\.com$/i,
  /(^|\.)dictionary\.com$/i,
  /(^|\.)thesaurus\.com$/i,
  /(^|\.)wikipedia\.[a-z.]+$/i,
  /(^|\.)britannica\.com$/i,
  /(^|\.)quickbooks\.[a-z.]+$/i,
  /(^|\.)intuit\.com$/i,
  /(^|\.)yelp\.com$/i,
  /(^|\.)tripadvisor\.com$/i,
  /(^|\.)googleadservices\.com$/i,
  /(^|\.)doubleclick\.net$/i,
  /(^|\.)duckduckgo\.com$/i,
];

const BLOCKED_AD_URL_REGEX = /(?:\/aclick(?:[/?#]|$)|[?&]adurl=)/i;

const LISTICLE_TITLE_PATTERNS: RegExp[] = [
  /^\s*(?:the\s+|top\s+|best\s+)?\d+\+?\s+(?:easy|best|quick|healthy|simple|delicious|cheap|favorite|amazing|ultimate|weeknight|comfort|family|dinner|lunch|breakfast|meal|meals|recipe|recipes|dish|dishes|food|foods|snack|snacks|dessert|desserts|ways|ideas|things)\b/i,
  /\b\d+\+?\s+(?:meals|recipes|dinners|lunches|breakfasts|ideas|dishes)\s+(?:for|to|that|you|under|in)\b/i,
  /^(?:the\s+)?(?:best|top|easy|quick|healthy|simple|favorite|ultimate|budget)\s+[\w\s-]{0,40}\b(?:meals|recipes|dinners|lunches|breakfasts|ideas|dishes)\b/i,
  /\b(?:dinner|meal|lunch|breakfast|recipe|weeknight)\s+ideas\b/i,
  /^what\s+to\s+(?:make|cook)\s+for\b/i,
];

const LISTICLE_URL_PATH_REGEX =
  /(?:^|\/)(?:roundup|roundups|meal-ideas|dinner-ideas|recipe-ideas|collections?|galleries|gallery|slideshows?|lists?|best-[^/]+-recipes|meal-prep-ideas|category|categories|tag|tags|topics?|menus?|ideas|recipes\/\d+|recipes\/[a-z]+\/?$)(?:\/|$)/i;

const TRACKING_PARAM_EXACT = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'si',
]);

const CACHE_MAX_ENTRIES = 100;
const PAGE_META_CACHE_MAX_ENTRIES = 500;
const PAGE_META_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const PRESET_TTL_MS = 30 * 60 * 1000;
const SEARCH_TTL_MS = 10 * 60 * 1000;
const DDG_MIN_INTERVAL_MS = 1500;
const SEARXNG_TIMEOUT_MS = 8000;
const BRAVE_TIMEOUT_MS = 8000;
const DDG_TIMEOUT_MS = 10000;
const ENRICH_CONCURRENCY = 8;
const ENRICH_MAX_ITEMS = 15;
const ENRICH_TIMEOUT_MS = 4500;
const ENRICH_OVERALL_TIMEOUT_MS = 7500;
const ENRICH_FAST_BUDGET_MS = 600;
const ENRICH_MAX_BYTES = 256 * 1024;

interface CacheEntry {
  items: DiscoverResultItem[];
  provider: DiscoverProvider;
  expiresAt: number;
}

interface PageMetaCacheEntry {
  imageUrl: string | null;
  hasRecipeSchema: boolean;
  hasItemListSchema: boolean;
  pageTitle: string | null;
  expiresAt: number;
}

const searchCache = new Map<string, CacheEntry>();
const pageMetaCache = new Map<string, PageMetaCacheEntry>();
const inFlightEnrichments = new Map<string, Promise<void>>();
let ddgQueue: Promise<void> = Promise.resolve();
let lastDdgRequestAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getCachedPageMeta(normalizedUrl: string): PageMetaCacheEntry | null {
  const entry = pageMetaCache.get(normalizedUrl);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    pageMetaCache.delete(normalizedUrl);
    return null;
  }
  pageMetaCache.delete(normalizedUrl);
  pageMetaCache.set(normalizedUrl, entry);
  return entry;
}

function setCachedPageMeta(
  normalizedUrl: string,
  entry: PageMetaCacheEntry,
): void {
  if (pageMetaCache.has(normalizedUrl)) {
    pageMetaCache.delete(normalizedUrl);
  } else if (pageMetaCache.size >= PAGE_META_CACHE_MAX_ENTRIES) {
    const oldestKey = pageMetaCache.keys().next().value;
    if (oldestKey !== undefined) {
      pageMetaCache.delete(oldestKey);
    }
  }
  pageMetaCache.set(normalizedUrl, entry);
}

export function resetDiscoverCacheAndPacingForTests(): void {
  searchCache.clear();
  pageMetaCache.clear();
  inFlightEnrichments.clear();
  ddgQueue = Promise.resolve();
  lastDdgRequestAt = 0;
  resetTheMealDbCacheForTests();
}

export function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    });
}

function stripTagsAndNormalizeSpace(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function decodeDuckDuckGoUrl(rawHref: string): string | null {
  const decoded = decodeHtmlEntities(rawHref).trim();
  if (!decoded) return null;

  const withScheme = decoded.startsWith('//') ? `https:${decoded}` : decoded;

  try {
    const parsed = new URL(withScheme);
    const host = parsed.hostname.toLowerCase();
    if (
      (host === 'duckduckgo.com' || host.endsWith('.duckduckgo.com')) &&
      parsed.pathname.startsWith('/l/')
    ) {
      const uddg = parsed.searchParams.get('uddg');
      if (!uddg) return null;
      return uddg;
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function normalizeRecipeUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }

    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    parsed.hostname = host;
    parsed.hash = '';

    for (const key of [...parsed.searchParams.keys()]) {
      const lower = key.toLowerCase();
      if (lower.startsWith('utm_') || TRACKING_PARAM_EXACT.has(lower)) {
        parsed.searchParams.delete(key);
      }
    }

    let pathname = parsed.pathname.replace(/\/+$/, '');
    if (pathname === '/') pathname = '';

    const search = parsed.searchParams.toString();
    return `${parsed.protocol}//${host}${pathname}${search ? `?${search}` : ''}`;
  } catch {
    return null;
  }
}

export function isBlockedRecipeDomain(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^www\./, '');
  return BLOCKED_DOMAIN_PATTERNS.some((pattern) => pattern.test(lower));
}

export function isListicleOrRoundup(title: string, url: string): boolean {
  const cleanTitle = decodeHtmlEntities(title).replace(/\s+/g, ' ').trim();
  if (
    cleanTitle &&
    LISTICLE_TITLE_PATTERNS.some((pattern) => pattern.test(cleanTitle))
  ) {
    return true;
  }

  try {
    const parsed = new URL(url);
    if (LISTICLE_URL_PATH_REGEX.test(parsed.pathname)) {
      return true;
    }
  } catch {
    if (LISTICLE_URL_PATH_REGEX.test(url)) {
      return true;
    }
  }

  return false;
}

function toValidHttpUrl(
  candidate: unknown,
  baseUrl?: string,
): string | null {
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  try {
    const parsed = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function buildRecipeSearchQuery(rawQuery: string): string {
  const trimmed = rawQuery.trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  if (/\brecipes?\b/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed} recipe`;
}

function getAttrValue(attrString: string, attrName: string): string | null {
  const regex = new RegExp(
    `\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    'i',
  );
  const match = regex.exec(attrString);
  if (!match) return null;
  return match[1] ?? match[2] ?? match[3] ?? null;
}

export function parseDuckDuckGoHtml(html: string): DiscoverResultItem[] {
  const anchorRegex =
    /<a\b([^>]*\bclass\s*=\s*["'][^"']*\b(?:result__a|result-link)\b[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi;
  const snippetRegex =
    /<(?:a|div|span|td)\b[^>]*\bclass\s*=\s*["'][^"']*\b(?:result__snippet|result-snippet)\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span|td)>/gi;

  const anchors: Array<{
    index: number;
    endIndex: number;
    href: string;
    title: string;
  }> = [];

  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(html)) !== null) {
    const attrs = match[1] ?? '';
    const inner = match[2] ?? '';
    const href = getAttrValue(attrs, 'href');
    const title = stripTagsAndNormalizeSpace(inner);
    if (href && title) {
      anchors.push({
        index: match.index,
        endIndex: match.index + match[0].length,
        href,
        title,
      });
    }
  }

  const snippets: Array<{ index: number; text: string }> = [];
  while ((match = snippetRegex.exec(html)) !== null) {
    snippets.push({
      index: match.index,
      text: stripTagsAndNormalizeSpace(match[1] ?? ''),
    });
  }

  const rawItems: Array<{ title: string; url: string; snippet: string }> = [];
  for (let i = 0; i < anchors.length; i++) {
    const current = anchors[i];
    if (!current) continue;
    const nextAnchorIndex = anchors[i + 1]?.index ?? html.length;
    const matchedSnippet = snippets.find(
      (s) => s.index > current.endIndex && s.index < nextAnchorIndex,
    );
    const unwrappedUrl = decodeDuckDuckGoUrl(current.href);
    if (!unwrappedUrl) continue;

    rawItems.push({
      title: current.title,
      url: unwrappedUrl,
      snippet: matchedSnippet?.text ?? '',
    });
  }

  return filterAndDedupeResults(rawItems);
}

export function filterAndDedupeResults(
  rawItems: Array<{
    title: string;
    url: string;
    snippet?: string;
    imageUrl?: string;
  }>,
  limit = 15,
): DiscoverResultItem[] {
  const seen = new Set<string>();
  const results: DiscoverResultItem[] = [];

  for (const item of rawItems) {
    const normalizedUrl = normalizeRecipeUrl(item.url);
    if (!normalizedUrl || seen.has(normalizedUrl)) continue;

    let domain = '';
    try {
      domain = new URL(normalizedUrl).hostname.replace(/^www\./, '');
    } catch {
      continue;
    }

    if (isBlockedRecipeDomain(domain)) continue;
    if (BLOCKED_AD_URL_REGEX.test(item.url)) continue;

    const title = decodeHtmlEntities(item.title).replace(/\s+/g, ' ').trim();
    if (!title) continue;

    if (isListicleOrRoundup(title, item.url)) continue;

    const snippet = decodeHtmlEntities(item.snippet ?? '')
      .replace(/\s+/g, ' ')
      .trim();

    const validImageUrl = toValidHttpUrl(item.imageUrl);

    seen.add(normalizedUrl);
    results.push({
      title,
      url: item.url.trim(),
      normalizedUrl,
      domain,
      snippet,
      ...(validImageUrl ? { imageUrl: validImageUrl } : {}),
    });

    if (results.length >= limit) break;
  }

  return results;
}

export function mapSearxngResults(
  payload: unknown,
  limit = 15,
): DiscoverResultItem[] {
  if (!payload || typeof payload !== 'object') return [];
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];

  const mapped: Array<{
    title: string;
    url: string;
    snippet: string;
    imageUrl?: string;
  }> = [];
  for (const entry of results) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as {
      title?: unknown;
      url?: unknown;
      content?: unknown;
      img_src?: unknown;
      thumbnail_src?: unknown;
      thumbnail?: unknown;
    };
    if (typeof row.title === 'string' && typeof row.url === 'string') {
      const candidateImg =
        toValidHttpUrl(row.img_src, row.url) ??
        toValidHttpUrl(row.thumbnail_src, row.url) ??
        toValidHttpUrl(row.thumbnail, row.url);
      mapped.push({
        title: row.title,
        url: row.url,
        snippet: typeof row.content === 'string' ? row.content : '',
        ...(candidateImg ? { imageUrl: candidateImg } : {}),
      });
    }
  }

  return filterAndDedupeResults(mapped, limit);
}

export function mapBraveResults(
  payload: unknown,
  limit = 15,
): DiscoverResultItem[] {
  if (!payload || typeof payload !== 'object') return [];
  const web = (payload as { web?: unknown }).web;
  if (!web || typeof web !== 'object') return [];
  const results = (web as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];

  const mapped: Array<{ title: string; url: string; snippet: string }> = [];
  for (const entry of results) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as {
      title?: unknown;
      url?: unknown;
      description?: unknown;
    };
    if (typeof row.title === 'string' && typeof row.url === 'string') {
      mapped.push({
        title: row.title,
        url: row.url,
        snippet: typeof row.description === 'string' ? row.description : '',
      });
    }
  }

  return filterAndDedupeResults(mapped, limit);
}

export interface PageRecipeMetadata {
  hasRecipeSchema: boolean;
  hasItemListSchema: boolean;
  pageTitle: string | null;
  imageUrl: string | null;
}

function hasSchemaType(typeVal: unknown, targetType: string): boolean {
  if (typeof typeVal === 'string') {
    return typeVal === targetType || typeVal.endsWith(`/${targetType}`);
  }
  if (Array.isArray(typeVal)) {
    return typeVal.some((t) => hasSchemaType(t, targetType));
  }
  return false;
}

function extractImageFromSchemaField(
  field: unknown,
  pageUrl: string,
): string | null {
  if (typeof field === 'string') {
    return toValidHttpUrl(field, pageUrl);
  }
  if (Array.isArray(field)) {
    for (const item of field) {
      const found = extractImageFromSchemaField(item, pageUrl);
      if (found) return found;
    }
    return null;
  }
  if (field && typeof field === 'object') {
    const obj = field as Record<string, unknown>;
    return (
      toValidHttpUrl(obj.url, pageUrl) ??
      toValidHttpUrl(obj.contentUrl, pageUrl)
    );
  }
  return null;
}

function inspectJsonLdNode(
  node: unknown,
  pageUrl: string,
  acc: {
    hasRecipeSchema: boolean;
    hasItemListSchema: boolean;
    recipeImageUrl: string | null;
  },
): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) inspectJsonLdNode(item, pageUrl, acc);
    return;
  }

  const record = node as Record<string, unknown>;
  if (hasSchemaType(record['@type'], 'Recipe')) {
    acc.hasRecipeSchema = true;
    if (!acc.recipeImageUrl) {
      acc.recipeImageUrl = extractImageFromSchemaField(record.image, pageUrl);
    }
  } else if (hasSchemaType(record['@type'], 'ItemList')) {
    acc.hasItemListSchema = true;
  }

  if (Array.isArray(record['@graph'])) {
    inspectJsonLdNode(record['@graph'], pageUrl, acc);
  }

  for (const val of Object.values(record)) {
    if (val && typeof val === 'object') {
      inspectJsonLdNode(val, pageUrl, acc);
    }
  }
}

function extractHtmlMetaImage(
  html: string,
  pageUrl: string,
): string | null {
  const metaKeys = [
    'og:image:secure_url',
    'og:image:url',
    'og:image',
    'twitter:image',
    'twitter:image:src',
  ];
  for (const key of metaKeys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const patterns = [
      new RegExp(
        `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
        'i',
      ),
      new RegExp(
        `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
        'i',
      ),
    ];
    for (const pattern of patterns) {
      const match = pattern.exec(html);
      if (match?.[1]) {
        const decoded = decodeJsonLdEntities(match[1]).trim();
        const valid = toValidHttpUrl(decoded, pageUrl);
        if (valid) return valid;
      }
    }
  }

  const linkPatterns = [
    /<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']/i,
    /<link[^>]+href=["']([^"']+)["'][^>]+rel=["']image_src["']/i,
  ];
  for (const pattern of linkPatterns) {
    const match = pattern.exec(html);
    if (match?.[1]) {
      const decoded = decodeJsonLdEntities(match[1]).trim();
      const valid = toValidHttpUrl(decoded, pageUrl);
      if (valid) return valid;
    }
  }

  return null;
}

export function extractRecipeMetadataFromHtml(
  html: string,
  pageUrl: string,
): PageRecipeMetadata {
  const canonicalMatch =
    /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i.exec(html) ??
    /<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i.exec(html);
  const effectiveBaseUrl =
    (canonicalMatch?.[1] && toValidHttpUrl(canonicalMatch[1], pageUrl)) ||
    pageUrl;

  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const pageTitle = titleMatch?.[1]
    ? stripTagsAndNormalizeSpace(titleMatch[1]) || null
    : null;

  const jsonLdState = {
    hasRecipeSchema: false,
    hasItemListSchema: false,
    recipeImageUrl: null as string | null,
  };

  const scriptRegex =
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptRegex.exec(html)) !== null) {
    const rawJson = match[1]?.trim();
    if (!rawJson) continue;
    try {
      const parsed: unknown = JSON.parse(rawJson);
      inspectJsonLdNode(parsed, effectiveBaseUrl, jsonLdState);
    } catch {
      // Truncated or malformed JSON-LD in bounded chunk; ignore gracefully
    }
  }

  const imageUrl =
    jsonLdState.recipeImageUrl ?? extractHtmlMetaImage(html, effectiveBaseUrl);

  return {
    hasRecipeSchema: jsonLdState.hasRecipeSchema,
    hasItemListSchema: jsonLdState.hasItemListSchema,
    pageTitle,
    imageUrl,
  };
}

function shouldStopEnrichRead(html: string): boolean {
  const hasMetaImage =
    /<meta[^>]+(?:property|name)=["'](?:og:image(?::(?:secure_url|url))?|twitter:image(?::src)?)["']/i.test(
      html,
    ) ||
    /<meta[^>]+content=["'][^"']+["'][^>]+(?:property|name)=["'](?:og:image(?::(?:secure_url|url))?|twitter:image(?::src)?)["']/i.test(
      html,
    ) ||
    /<link[^>]+rel=["']image_src["']/i.test(html);
  if (!hasMetaImage) return false;

  const ldJsonBlockRegex =
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = ldJsonBlockRegex.exec(html)) !== null) {
    if (match[1] && /"Recipe"/i.test(match[1])) {
      return true;
    }
  }

  if (/<\/head>/i.test(html)) {
    const openCount = (
      html.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>/gi) ?? []
    ).length;
    const closedCount = (
      html.match(
        /<script[^>]*type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi,
      ) ?? []
    ).length;
    if (openCount === closedCount) {
      return true;
    }
  }

  return false;
}

export async function enrichSearchResults(
  items: DiscoverResultItem[],
  fetchFn: typeof fetch = fetch,
  options?: {
    onProgress?: (partialItems: DiscoverResultItem[]) => void;
  },
): Promise<DiscoverResultItem[]> {
  if (items.length === 0) return items;

  const targetCount = Math.min(items.length, ENRICH_MAX_ITEMS);
  const enrichedMeta: Array<{
    item: DiscoverResultItem;
    hasRecipeSchema: boolean;
    drop: boolean;
    originalIndex: number;
  }> = items.map((item, idx) => ({
    item,
    hasRecipeSchema: false,
    drop: false,
    originalIndex: idx,
  }));

  const emitProgress = () => {
    if (!options?.onProgress) return;
    const partial = enrichedMeta
      .filter((e) => !e.drop)
      .map((e) => e.item);
    options.onProgress(partial);
  };

  const applyMetaToEntry = (
    entry: (typeof enrichedMeta)[number],
    meta: PageRecipeMetadata,
  ): void => {
    if (
      !meta.hasRecipeSchema &&
      (meta.hasItemListSchema ||
        (meta.pageTitle &&
          isListicleOrRoundup(meta.pageTitle, entry.item.url)))
    ) {
      entry.drop = true;
      emitProgress();
      return;
    }

    entry.hasRecipeSchema = meta.hasRecipeSchema;
    if (meta.imageUrl) {
      entry.item = {
        ...entry.item,
        imageUrl: meta.imageUrl,
      };
      emitProgress();
    }
  };

  const overallController = new AbortController();
  const overallTimer = setTimeout(() => {
    overallController.abort();
  }, ENRICH_OVERALL_TIMEOUT_MS);

  let cursor = 0;
  let attemptedCount = 0;
  let failedCount = 0;

  async function worker(): Promise<void> {
    while (cursor < targetCount && !overallController.signal.aborted) {
      const idx = cursor++;
      const entry = enrichedMeta[idx];
      if (!entry) continue;

      if (entry.item.domain === 'themealdb.com') {
        entry.hasRecipeSchema = true;
        continue;
      }

      const cachedMeta = getCachedPageMeta(entry.item.normalizedUrl);
      if (cachedMeta) {
        applyMetaToEntry(entry, cachedMeta);
        continue;
      }

      attemptedCount++;
      try {
        const { response: res, finalUrl } = await safeFetch(entry.item.url, {
          method: 'GET',
          headers: {
            Accept: 'text/html,application/xhtml+xml',
          },
          timeoutMs: ENRICH_TIMEOUT_MS,
          signal: overallController.signal,
          fetchFn,
        });

        if (!res.ok) {
          await res.body?.cancel().catch(() => undefined);
          failedCount++;
          continue;
        }

        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (
          contentType &&
          !contentType.includes('text/html') &&
          !contentType.includes('application/xhtml+xml')
        ) {
          await res.body?.cancel().catch(() => undefined);
          failedCount++;
          continue;
        }

        const html = await readBoundedText(
          res,
          ENRICH_MAX_BYTES,
          shouldStopEnrichRead,
        );
        const meta = extractRecipeMetadataFromHtml(html, finalUrl.toString());

        setCachedPageMeta(entry.item.normalizedUrl, {
          ...meta,
          expiresAt: Date.now() + PAGE_META_CACHE_TTL_MS,
        });

        applyMetaToEntry(entry, meta);
      } catch {
        failedCount++;
        // Keep original search item if enrichment times out or fails
      }
    }
  }

  try {
    const workerCount = Math.min(ENRICH_CONCURRENCY, targetCount);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  } finally {
    clearTimeout(overallTimer);
  }

  if (attemptedCount > 0 && failedCount === attemptedCount) {
    console.warn(
      `[discover] Metadata enrichment failed for all ${attemptedCount} upstream URLs; keeping original search results`,
    );
  }

  const kept = enrichedMeta.filter((e) => !e.drop);
  const verifiedCount = kept.filter((e) => e.hasRecipeSchema).length;
  const filtered =
    verifiedCount >= 4
      ? kept.filter((e) => e.hasRecipeSchema || Boolean(e.item.imageUrl))
      : kept;

  filtered.sort((a, b) => {
    const scoreA =
      (a.hasRecipeSchema ? 2 : 0) + (a.item.imageUrl ? 1 : 0);
    const scoreB =
      (b.hasRecipeSchema ? 2 : 0) + (b.item.imageUrl ? 1 : 0);
    if (scoreA !== scoreB) return scoreB - scoreA;
    return a.originalIndex - b.originalIndex;
  });

  return filtered.map((e) => e.item);
}

function getCachedEntry(key: string): CacheEntry | null {
  const entry = searchCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    searchCache.delete(key);
    return null;
  }
  searchCache.delete(key);
  searchCache.set(key, entry);
  return entry;
}

function setCachedEntry(key: string, entry: CacheEntry): void {
  if (searchCache.has(key)) {
    searchCache.delete(key);
  } else if (searchCache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey !== undefined) {
      searchCache.delete(oldestKey);
    }
  }
  searchCache.set(key, entry);
}

async function withDuckDuckGoPacing<T>(fn: () => Promise<T>): Promise<T> {
  const next = ddgQueue.then(async () => {
    const elapsed = Date.now() - lastDdgRequestAt;
    if (lastDdgRequestAt > 0 && elapsed < DDG_MIN_INTERVAL_MS) {
      await sleep(DDG_MIN_INTERVAL_MS - elapsed);
    }
    lastDdgRequestAt = Date.now();
    return fn();
  });

  ddgQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function querySearxng(
  baseUrl: string,
  effectiveQuery: string,
  limit: number,
  fetchFn: typeof fetch,
): Promise<DiscoverResultItem[] | null> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const url = `${cleanBase}/search?q=${encodeURIComponent(effectiveQuery)}&format=json&categories=general`;
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(SEARXNG_TIMEOUT_MS),
      cache: 'no-store',
    });
    if (res.status === 403) {
      console.warn(
        '[discover] SearXNG returned HTTP 403; ensure "json" is enabled under search.formats in SearXNG settings.yml; falling back',
      );
      return null;
    }
    if (!res.ok) {
      console.warn(`[discover] SearXNG returned HTTP ${res.status}; falling back`);
      return null;
    }
    const json: unknown = await res.json();
    return mapSearxngResults(json, limit);
  } catch (err) {
    console.warn(
      `[discover] SearXNG failed (${err instanceof Error ? err.message : String(err)}); falling back`,
    );
    return null;
  }
}

async function queryBraveSearch(
  apiKey: string,
  effectiveQuery: string,
  limit: number,
  fetchFn: typeof fetch,
): Promise<DiscoverResultItem[] | null> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(effectiveQuery)}&count=12`;
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        'X-Subscription-Token': apiKey,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(BRAVE_TIMEOUT_MS),
      cache: 'no-store',
    });
    if (!res.ok) {
      console.warn(
        `[discover] Brave Search returned HTTP ${res.status}; falling back`,
      );
      return null;
    }
    const json: unknown = await res.json();
    return mapBraveResults(json, limit);
  } catch (err) {
    console.warn(
      `[discover] Brave Search failed (${err instanceof Error ? err.message : String(err)}); falling back`,
    );
    return null;
  }
}

const DDG_HEADERS = {
  'Content-Type': 'application/x-www-form-urlencoded',
  'User-Agent': BROWSER_USER_AGENT,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': DEFAULT_ACCEPT_LANGUAGE,
};

async function queryDuckDuckGo(
  effectiveQuery: string,
  limit: number,
  fetchFn: typeof fetch,
): Promise<
  | { ok: true; items: DiscoverResultItem[] }
  | { ok: false; errorCode: 'rate_limited' | 'upstream_error'; message: string }
> {
  return withDuckDuckGoPacing(async () => {
    try {
      const body = new URLSearchParams({ q: effectiveQuery }).toString();
      const htmlRes = await fetchFn('https://html.duckduckgo.com/html/', {
        method: 'POST',
        headers: DDG_HEADERS,
        body,
        signal: AbortSignal.timeout(DDG_TIMEOUT_MS),
        cache: 'no-store',
      });

      if (htmlRes.status === 202 || htmlRes.status === 429) {
        // Single fallback attempt against DuckDuckGo Lite
        const liteRes = await fetchFn('https://lite.duckduckgo.com/lite/', {
          method: 'POST',
          headers: DDG_HEADERS,
          body,
          signal: AbortSignal.timeout(DDG_TIMEOUT_MS),
          cache: 'no-store',
        });

        if (liteRes.ok && liteRes.status !== 202) {
          const liteHtml = await liteRes.text();
          const liteItems = parseDuckDuckGoHtml(liteHtml).slice(0, limit);
          if (liteItems.length > 0) {
            return { ok: true, items: liteItems };
          }
        }

        return {
          ok: false,
          errorCode: 'rate_limited',
          message:
            'Web search is temporarily rate-limited. Please wait a few seconds and try again, or paste a recipe URL directly in Import.',
        };
      }

      if (!htmlRes.ok) {
        return {
          ok: false,
          errorCode: 'upstream_error',
          message: `Search provider returned HTTP ${htmlRes.status}.`,
        };
      }

      const html = await htmlRes.text();
      const items = parseDuckDuckGoHtml(html).slice(0, limit);
      return { ok: true, items };
    } catch (err) {
      return {
        ok: false,
        errorCode: 'upstream_error',
        message:
          err instanceof Error
            ? `Search request failed: ${err.message}`
            : 'Search request failed.',
      };
    }
  });
}

export async function searchRecipes(options: {
  query: string;
  isPreset?: boolean;
  refresh?: boolean;
  limit?: number;
  enrich?: boolean;
  fastEnrichBudgetMs?: number;
  fetchFn?: typeof fetch;
}): Promise<DiscoverSearchOutcome> {
  const effectiveQuery = buildRecipeSearchQuery(options.query);
  if (!effectiveQuery) {
    return {
      ok: false,
      errorCode: 'invalid_query',
      message: 'Please enter a search term.',
    };
  }

  const limit = options.limit ?? 15;
  const shouldEnrich = options.enrich ?? true;
  const fastBudgetMs = options.fastEnrichBudgetMs ?? ENRICH_FAST_BUDGET_MS;
  const cacheKey = `${options.isPreset ? 'preset' : 'query'}:${effectiveQuery.toLowerCase()}:${limit}`;

  if (!options.refresh) {
    const cached = getCachedEntry(cacheKey);
    if (cached) {
      return {
        ok: true,
        provider: cached.provider,
        cached: true,
        enriching: inFlightEnrichments.has(cacheKey),
        items: cached.items,
      };
    }
  }

  const fetchFn = options.fetchFn ?? fetch;
  const ttlMs = options.isPreset ? PRESET_TTL_MS : SEARCH_TTL_MS;
  const searxngUrl = process.env.SEARXNG_URL?.trim();
  const braveApiKey = process.env.BRAVE_SEARCH_API_KEY?.trim();

  const finalizeWithAsyncEnrichment = async (
    rawItems: DiscoverResultItem[],
    provider: DiscoverProvider,
  ): Promise<DiscoverSearchOutcome> => {
    setCachedEntry(cacheKey, {
      items: rawItems,
      provider,
      expiresAt: Date.now() + ttlMs,
    });

    if (!shouldEnrich || rawItems.length === 0) {
      return {
        ok: true,
        provider,
        cached: false,
        enriching: false,
        items: rawItems,
      };
    }

    let enrichPromise = inFlightEnrichments.get(cacheKey);
    if (!enrichPromise) {
      enrichPromise = enrichSearchResults(rawItems, fetchFn, {
        onProgress: (partialItems) => {
          setCachedEntry(cacheKey, {
            items: partialItems,
            provider,
            expiresAt: Date.now() + ttlMs,
          });
        },
      })
        .then((enriched) => {
          setCachedEntry(cacheKey, {
            items: enriched,
            provider,
            expiresAt: Date.now() + ttlMs,
          });
        })
        .catch(() => undefined)
        .finally(() => {
          if (inFlightEnrichments.get(cacheKey) === enrichPromise) {
            inFlightEnrichments.delete(cacheKey);
          }
        });
      inFlightEnrichments.set(cacheKey, enrichPromise);
    }

    if (fastBudgetMs > 0) {
      await Promise.race([enrichPromise, sleep(fastBudgetMs)]);
    }

    const latest = searchCache.get(cacheKey);
    const stillEnriching = inFlightEnrichments.has(cacheKey);
    return {
      ok: true,
      provider,
      cached: false,
      enriching: stillEnriching,
      items: latest?.items ?? rawItems,
    };
  };

  // 1. SearXNG
  if (searxngUrl) {
    const searxItems = await querySearxng(
      searxngUrl,
      effectiveQuery,
      limit,
      fetchFn,
    );
    if (searxItems !== null) {
      return finalizeWithAsyncEnrichment(searxItems, 'searxng');
    }
  }

  // 2. Brave Search API (optional)
  if (braveApiKey) {
    const braveItems = await queryBraveSearch(
      braveApiKey,
      effectiveQuery,
      limit,
      fetchFn,
    );
    if (braveItems !== null) {
      return finalizeWithAsyncEnrichment(braveItems, 'brave');
    }
  }

  // 3. DuckDuckGo (HTML + Lite fallback)
  const ddgResult = await queryDuckDuckGo(effectiveQuery, limit, fetchFn);
  if (ddgResult.ok) {
    return finalizeWithAsyncEnrichment(ddgResult.items, 'duckduckgo');
  }

  // 4. TheMealDB automatic fallback when web search tiers are rate-limited or unavailable
  try {
    const mealDbItems = await searchTheMealDb(options.query, limit, fetchFn);
    return {
      ok: true,
      provider: 'themealdb',
      cached: false,
      enriching: false,
      items: mealDbItems,
      fallbackUsed: true,
      fallbackReason:
        ddgResult.errorCode === 'rate_limited'
          ? 'Web search was temporarily rate-limited; showing built-in recipe catalog results.'
          : 'Web search is temporarily unavailable; showing built-in recipe catalog results.',
    };
  } catch (err) {
    console.warn(
      '[discover] TheMealDB fallback failed:',
      err instanceof Error ? err.message : String(err),
    );
    return ddgResult;
  }
}

export async function getDiscoverRecommendations(options?: {
  refresh?: boolean;
  perSectionLimit?: number;
  enrich?: boolean;
  fetchFn?: typeof fetch;
}): Promise<DiscoverRecommendationsOutcome> {
  const perSectionLimit = options?.perSectionLimit ?? 5;
  const fetchFn = options?.fetchFn ?? fetch;

  // Always serve Discover Home directly from TheMealDB for instant, ad-free recipes with guaranteed thumbnails
  try {
    const mealDbRec = await getTheMealDbRecommendations({
      refresh: options?.refresh,
      perSectionLimit,
      fetchFn,
    });
    const nonEmpty = mealDbRec.sections.some((s) => s.items.length > 0);
    if (!nonEmpty) {
      return {
        ok: false,
        errorCode: 'upstream_error',
        message: 'Could not load recipe recommendations right now.',
      };
    }
    return {
      ok: true,
      provider: 'themealdb',
      cached: mealDbRec.cached,
      sections: mealDbRec.sections,
    };
  } catch (err) {
    return {
      ok: false,
      errorCode: 'upstream_error',
      message:
        err instanceof Error
          ? `Could not load recipe recommendations: ${err.message}`
          : 'Could not load recipe recommendations right now.',
    };
  }
}
