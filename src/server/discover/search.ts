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
  /(^|\.)wikipedia\.org$/i,
  /(^|\.)yelp\.com$/i,
  /(^|\.)tripadvisor\.com$/i,
  /(^|\.)duckduckgo\.com$/i,
];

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
const PRESET_TTL_MS = 30 * 60 * 1000;
const SEARCH_TTL_MS = 10 * 60 * 1000;
const DDG_MIN_INTERVAL_MS = 1500;
const SEARXNG_TIMEOUT_MS = 8000;
const BRAVE_TIMEOUT_MS = 8000;
const DDG_TIMEOUT_MS = 10000;

interface CacheEntry {
  items: DiscoverResultItem[];
  provider: DiscoverProvider;
  expiresAt: number;
}

const searchCache = new Map<string, CacheEntry>();
let ddgQueue: Promise<void> = Promise.resolve();
let lastDdgRequestAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function resetDiscoverCacheAndPacingForTests(): void {
  searchCache.clear();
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

    const title = decodeHtmlEntities(item.title).replace(/\s+/g, ' ').trim();
    if (!title) continue;

    const snippet = decodeHtmlEntities(item.snippet ?? '')
      .replace(/\s+/g, ' ')
      .trim();

    seen.add(normalizedUrl);
    results.push({
      title,
      url: item.url.trim(),
      normalizedUrl,
      domain,
      snippet,
      ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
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

  const mapped: Array<{ title: string; url: string; snippet: string }> = [];
  for (const entry of results) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as {
      title?: unknown;
      url?: unknown;
      content?: unknown;
    };
    if (typeof row.title === 'string' && typeof row.url === 'string') {
      mapped.push({
        title: row.title,
        url: row.url,
        snippet: typeof row.content === 'string' ? row.content : '',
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
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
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
  const cacheKey = `${options.isPreset ? 'preset' : 'query'}:${effectiveQuery.toLowerCase()}:${limit}`;

  if (!options.refresh) {
    const cached = getCachedEntry(cacheKey);
    if (cached) {
      return {
        ok: true,
        provider: cached.provider,
        cached: true,
        items: cached.items,
      };
    }
  }

  const fetchFn = options.fetchFn ?? fetch;
  const ttlMs = options.isPreset ? PRESET_TTL_MS : SEARCH_TTL_MS;
  const searxngUrl = process.env.SEARXNG_URL?.trim();
  const braveApiKey = process.env.BRAVE_SEARCH_API_KEY?.trim();

  // 1. SearXNG
  if (searxngUrl) {
    const searxItems = await querySearxng(
      searxngUrl,
      effectiveQuery,
      limit,
      fetchFn,
    );
    if (searxItems !== null) {
      setCachedEntry(cacheKey, {
        items: searxItems,
        provider: 'searxng',
        expiresAt: Date.now() + ttlMs,
      });
      return {
        ok: true,
        provider: 'searxng',
        cached: false,
        items: searxItems,
      };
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
      setCachedEntry(cacheKey, {
        items: braveItems,
        provider: 'brave',
        expiresAt: Date.now() + ttlMs,
      });
      return {
        ok: true,
        provider: 'brave',
        cached: false,
        items: braveItems,
      };
    }
  }

  // 3. DuckDuckGo (HTML + Lite fallback)
  const ddgResult = await queryDuckDuckGo(effectiveQuery, limit, fetchFn);
  if (ddgResult.ok) {
    setCachedEntry(cacheKey, {
      items: ddgResult.items,
      provider: 'duckduckgo',
      expiresAt: Date.now() + ttlMs,
    });

    return {
      ok: true,
      provider: 'duckduckgo',
      cached: false,
      items: ddgResult.items,
    };
  }

  // 4. TheMealDB automatic fallback when web search tiers are rate-limited or unavailable
  try {
    const mealDbItems = await searchTheMealDb(options.query, limit, fetchFn);
    return {
      ok: true,
      provider: 'themealdb',
      cached: false,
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
  fetchFn?: typeof fetch;
}): Promise<DiscoverRecommendationsOutcome> {
  const perSectionLimit = options?.perSectionLimit ?? 5;
  const fetchFn = options?.fetchFn ?? fetch;
  const searxngUrl = process.env.SEARXNG_URL?.trim();
  const braveApiKey = process.env.BRAVE_SEARCH_API_KEY?.trim();

  // Zero-config default: populate directly from TheMealDB without firing 4 cold DuckDuckGo requests
  if (!searxngUrl && !braveApiKey) {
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

  // Configured web provider path (SearXNG / Brave) with per-shelf TheMealDB fallback
  const sections: DiscoverSection[] = [];
  let provider: DiscoverProvider = searxngUrl ? 'searxng' : 'brave';
  let allCached = true;
  let fallbackUsed = false;

  for (const shelf of RECOMMENDATION_SHELVES) {
    const effectiveQuery = buildRecipeSearchQuery(shelf.query);
    const cacheKey = `preset:${effectiveQuery.toLowerCase()}:${perSectionLimit}`;

    if (!options?.refresh) {
      const cached = getCachedEntry(cacheKey);
      if (cached) {
        provider = cached.provider;
        sections.push({
          id: shelf.id,
          title: shelf.title,
          query: shelf.query,
          items: cached.items,
        });
        continue;
      }
    }

    allCached = false;
    let shelfItems: DiscoverResultItem[] | null = null;
    let shelfProvider: DiscoverProvider | null = null;

    if (searxngUrl) {
      const items = await querySearxng(
        searxngUrl,
        effectiveQuery,
        perSectionLimit,
        fetchFn,
      );
      if (items !== null) {
        shelfItems = items;
        shelfProvider = 'searxng';
      }
    }

    if (shelfItems === null && braveApiKey) {
      const items = await queryBraveSearch(
        braveApiKey,
        effectiveQuery,
        perSectionLimit,
        fetchFn,
      );
      if (items !== null) {
        shelfItems = items;
        shelfProvider = 'brave';
      }
    }

    if (shelfItems !== null && shelfProvider) {
      provider = shelfProvider;
      setCachedEntry(cacheKey, {
        items: shelfItems,
        provider: shelfProvider,
        expiresAt: Date.now() + PRESET_TTL_MS,
      });
      sections.push({
        id: shelf.id,
        title: shelf.title,
        query: shelf.query,
        items: shelfItems,
      });
      continue;
    }

    // Fall back per shelf to TheMealDB rather than hitting DuckDuckGo 4 times
    try {
      const mealDbItems = await searchTheMealDb(
        shelf.query,
        perSectionLimit,
        fetchFn,
      );
      fallbackUsed = true;
      sections.push({
        id: shelf.id,
        title: shelf.title,
        query: shelf.query,
        items: mealDbItems,
      });
    } catch (err) {
      console.warn(
        `[discover] Shelf "${shelf.title}" fallback failed:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  if (sections.length === 0) {
    return {
      ok: false,
      errorCode: 'upstream_error',
      message: 'Could not load recipe recommendations right now.',
    };
  }

  return {
    ok: true,
    provider: fallbackUsed && sections.every((s) => s.items.every((i) => i.domain === 'themealdb.com'))
      ? 'themealdb'
      : provider,
    cached: allCached,
    sections,
    ...(fallbackUsed
      ? {
          fallbackUsed: true,
          fallbackReason:
            'Configured web search was unavailable; showing built-in recipe catalog results.',
        }
      : {}),
  };
}
