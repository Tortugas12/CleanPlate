'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  CheckCircle2,
  Compass,
  ExternalLink,
  Globe,
  Info,
  Link2,
  PackageCheck,
  RefreshCw,
  Search,
  Sparkles,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import {
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorBanner,
} from '@/components/ui';
import type { PantryItemRecord } from '@/domain/types';

type DiscoverProviderType = 'searxng' | 'brave' | 'duckduckgo' | 'themealdb';

interface DiscoverCardItem {
  title: string;
  url: string;
  normalizedUrl: string;
  domain: string;
  snippet: string;
  imageUrl?: string;
  savedRecipeId: string | null;
}

interface DiscoverSection {
  id: string;
  title: string;
  query: string;
  items: DiscoverCardItem[];
}

interface DiscoverApiResponse {
  mode: 'search' | 'recommendations';
  query?: string;
  category?: string | null;
  provider?: DiscoverProviderType;
  cached?: boolean;
  rateLimited?: boolean;
  fallbackUsed?: boolean;
  fallbackReason?: string | null;
  errorCode?: string;
  message?: string | null;
  items?: DiscoverCardItem[];
  sections?: DiscoverSection[];
  error?: string;
}

function formatProviderLabel(provider: DiscoverProviderType): string {
  switch (provider) {
    case 'searxng':
      return 'SearXNG';
    case 'brave':
      return 'Brave Search';
    case 'duckduckgo':
      return 'DuckDuckGo';
    case 'themealdb':
      return 'TheMealDB Catalog';
  }
}

const QUICK_FILTERS = [
  { slug: 'gluten-free', label: 'Gluten-Free' },
  { slug: 'allergy-friendly', label: 'Allergy-Friendly' },
  { slug: 'quick-meals', label: 'Quick Meals' },
  { slug: 'dessert', label: 'Dessert' },
  { slug: 'weeknight-dinners', label: 'Weeknight Dinners' },
  { slug: 'high-protein', label: 'High-Protein' },
  { slug: 'vegetarian', label: 'Vegetarian' },
  { slug: 'one-pot', label: 'One-Pot' },
] as const;

const BASIC_PANTRY_STAPLES = new Set([
  'salt',
  'kosher salt',
  'sea salt',
  'table salt',
  'pepper',
  'black pepper',
  'water',
  'oil',
  'olive oil',
  'vegetable oil',
  'canola oil',
  'cooking oil',
  'butter',
  'sugar',
]);

function pickPantrySearchIngredients(items: PantryItemRecord[]): string[] {
  const inStock = items.filter((item) => item.inStock);
  if (inStock.length === 0) return [];

  const substantive = inStock.filter(
    (item) => !BASIC_PANTRY_STAPLES.has(item.normalizedName.toLowerCase()),
  );
  const pool = substantive.length > 0 ? substantive : inStock;

  // Pick up to 3 items from different categories when possible for better recipe matches
  const chosen: PantryItemRecord[] = [];
  const usedCategories = new Set<string>();

  for (const item of pool) {
    if (chosen.length >= 3) break;
    if (!usedCategories.has(item.category)) {
      chosen.push(item);
      usedCategories.add(item.category);
    }
  }
  for (const item of pool) {
    if (chosen.length >= 3) break;
    if (!chosen.some((c) => c.id === item.id)) {
      chosen.push(item);
    }
  }

  return chosen.map((item) => item.name.trim()).filter(Boolean);
}

function DiscoverSkeletonGrid({ count = 6 }: { count?: number }) {
  return (
    <div
      className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
      aria-busy="true"
      aria-label="Loading recipe ideas"
    >
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="rounded-2xl cp-surface border cp-border p-4 space-y-3"
        >
          <div className="aspect-[16/10] w-full rounded-xl cp-surface-muted animate-pulse" />
          <div className="space-y-2">
            <div className="h-5 w-28 rounded-full cp-surface-muted animate-pulse" />
            <div className="h-5 w-4/5 rounded-lg cp-surface-muted animate-pulse" />
            <div className="h-4 w-3/5 rounded-lg cp-surface-muted animate-pulse" />
          </div>
          <div className="h-11 w-full rounded-xl cp-surface-muted animate-pulse" />
        </div>
      ))}
    </div>
  );
}

function getDiscoverImageSrc(imageUrl?: string): string | null {
  if (!imageUrl) return null;
  const trimmed = imageUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return `/api/discover/image?url=${encodeURIComponent(trimmed)}`;
  }
  return trimmed;
}

function DiscoverResultCard({ item }: { item: DiscoverCardItem }) {
  const proxiedSrc = getDiscoverImageSrc(item.imageUrl);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showThumbnail = Boolean(proxiedSrc) && failedSrc !== proxiedSrc;

  return (
    <Card className="flex flex-col justify-between gap-4 hover:border-[#D95D39]/50 transition-colors">
      <div className="space-y-3">
        <div className="aspect-[16/10] w-full overflow-hidden rounded-xl cp-surface-muted border cp-border">
          {showThumbnail && proxiedSrc ? (
            <img
              src={proxiedSrc}
              alt={item.title}
              loading="lazy"
              onError={() => setFailedSrc(proxiedSrc)}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-[#D95D39]/10 text-[#D95D39]/60">
              <UtensilsCrossed className="w-9 h-9" aria-hidden="true" />
            </div>
          )}
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold cp-surface-muted cp-ink-muted max-w-full truncate">
              <Globe className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{item.domain}</span>
            </span>
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${item.title} in new tab`}
              className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg hover:bg-[var(--cp-surface-muted)] cp-ink-muted shrink-0"
            >
              <ExternalLink className="w-4 h-4" />
            </a>
          </div>

          <h3 className="text-base sm:text-lg font-bold cp-ink line-clamp-2 leading-snug">
            {item.title}
          </h3>

          {item.snippet ? (
            <p className="text-sm cp-ink-muted line-clamp-2 leading-relaxed">
              {item.snippet}
            </p>
          ) : null}
        </div>
      </div>

      <div className="pt-1">
        {item.savedRecipeId ? (
          <Link
            href={`/recipes/${item.savedRecipeId}`}
            className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl text-sm font-semibold cp-pantry-badge border border-current/15 transition-opacity hover:opacity-90"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            Already Saved
          </Link>
        ) : (
          <Link
            href={`/import?url=${encodeURIComponent(item.url)}`}
            className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl text-sm font-semibold cp-accent-bg shadow-xs transition-colors"
          >
            <Sparkles className="w-4 h-4 shrink-0" />
            Import &amp; Preview
          </Link>
        )}
      </div>
    </Card>
  );
}

export default function DiscoverPage() {
  const router = useRouter();
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [pantryActive, setPantryActive] = useState(false);
  const [pantryHint, setPantryHint] = useState<string | null>(null);
  const [pantryLoading, setPantryLoading] = useState(false);

  const [mode, setMode] = useState<'recommendations' | 'search'>('recommendations');
  const [sections, setSections] = useState<DiscoverSection[]>([]);
  const [items, setItems] = useState<DiscoverCardItem[]>([]);
  const [provider, setProvider] = useState<DiscoverProviderType | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isRateLimited, setIsRateLimited] = useState(false);
  const [fallbackReason, setFallbackReason] = useState<string | null>(null);

  const queryDiscover = useCallback(
    async (opts: {
      q?: string;
      category?: string | null;
      refresh?: boolean;
    }): Promise<DiscoverApiResponse | null> => {
      const params = new URLSearchParams();
      if (opts.q && opts.q.trim()) {
        params.set('q', opts.q.trim());
        params.set('mode', 'search');
      }
      if (opts.category) {
        params.set('category', opts.category);
        params.set('mode', 'search');
      }
      if (!opts.q?.trim() && !opts.category) {
        params.set('mode', 'recommendations');
      }
      if (opts.refresh) {
        params.set('refresh', '1');
      }

      const res = await fetch(`/api/discover?${params.toString()}`, {
        cache: 'no-store',
      });

      if (res.status === 401) {
        router.push('/login');
        return null;
      }

      const data = (await res.json()) as DiscoverApiResponse;
      return { ...data, _ok: res.ok, _status: res.status } as DiscoverApiResponse & {
        _ok: boolean;
        _status: number;
      };
    },
    [router],
  );

  const applyDiscoverResponse = useCallback(
    (
      data: (DiscoverApiResponse & { _ok?: boolean; _status?: number }) | null,
    ) => {
      if (!data) return;
      if (data._ok === false) {
        setFallbackReason(null);
        setIsRateLimited(
          data._status === 429 || data.errorCode === 'rate_limited',
        );
        setError(
          data.message ||
            data.error ||
            'Could not reach recipe web search right now.',
        );
        if (data.mode === 'search') {
          setMode('search');
          setItems([]);
        } else {
          setMode('recommendations');
          setSections([]);
        }
        return;
      }

      setProvider(data.provider ?? null);
      if (data.fallbackUsed) {
        setFallbackReason(
          data.fallbackReason ||
            'Web search was temporarily rate-limited; showing built-in recipe catalog results.',
        );
      } else {
        setFallbackReason(null);
      }
      if (data.rateLimited && data.message) {
        setIsRateLimited(true);
        setError(data.message);
      }

      if (data.mode === 'search') {
        setMode('search');
        setItems(data.items ?? []);
      } else {
        setMode('recommendations');
        setSections(data.sections ?? []);
      }
    },
    [],
  );

  const fetchDiscover = useCallback(
    async (opts: {
      q?: string;
      category?: string | null;
      refresh?: boolean;
    }) => {
      setLoading(true);
      setError(null);
      setIsRateLimited(false);
      setFallbackReason(null);

      try {
        const data = await queryDiscover(opts);
        applyDiscoverResponse(data);
      } catch {
        setError('Network error while searching for recipes.');
      } finally {
        setLoading(false);
      }
    },
    [applyDiscoverResponse, queryDiscover],
  );

  useEffect(() => {
    let active = true;
    queryDiscover({})
      .then((data) => {
        if (!active) return;
        applyDiscoverResponse(data);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setError('Network error while searching for recipes.');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applyDiscoverResponse, queryDiscover]);

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = searchInput.trim();
    setPantryActive(false);
    setPantryHint(null);
    if (!trimmed && !activeCategory) {
      setActiveQuery('');
      void fetchDiscover({});
      return;
    }
    setActiveQuery(trimmed);
    void fetchDiscover({ q: trimmed, category: activeCategory });
  }

  function handleClearSearch() {
    setSearchInput('');
    setActiveQuery('');
    setActiveCategory(null);
    setPantryActive(false);
    setPantryHint(null);
    void fetchDiscover({});
  }

  function handleCategoryClick(slug: string) {
    setPantryActive(false);
    setPantryHint(null);
    const nextCategory = activeCategory === slug ? null : slug;
    setActiveCategory(nextCategory);
    const trimmed = searchInput.trim();
    setActiveQuery(trimmed);
    if (!nextCategory && !trimmed) {
      void fetchDiscover({});
    } else {
      void fetchDiscover({ q: trimmed, category: nextCategory });
    }
  }

  async function handleUseMyPantry() {
    if (pantryActive) {
      handleClearSearch();
      return;
    }

    setPantryLoading(true);
    setPantryHint(null);
    setError(null);

    try {
      const res = await fetch('/api/pantry', { cache: 'no-store' });
      if (res.status === 401) {
        router.push('/login');
        return;
      }
      if (!res.ok) {
        throw new Error('Could not read your pantry right now.');
      }
      const data = (await res.json()) as { items?: PantryItemRecord[] };
      const chosen = pickPantrySearchIngredients(data.items ?? []);

      if (chosen.length === 0) {
        setPantryActive(false);
        setPantryHint(
          'Your pantry is empty. Add in-stock ingredients in Pantry to discover matching recipes.',
        );
        return;
      }

      const queryText = `${chosen.join(' ')} recipe`;
      setPantryActive(true);
      setActiveCategory(null);
      setSearchInput(queryText);
      setActiveQuery(queryText);
      void fetchDiscover({ q: queryText });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load pantry items.',
      );
    } finally {
      setPantryLoading(false);
    }
  }

  function handleRetry() {
    if (mode === 'search' && (activeQuery || activeCategory)) {
      void fetchDiscover({
        q: activeQuery,
        category: activeCategory,
        refresh: true,
      });
    } else {
      void fetchDiscover({ refresh: true });
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold cp-ink flex items-center gap-2.5">
            <Compass className="w-7 h-7 cp-accent-text shrink-0" />
            Discover Recipes
          </h1>
          <p className="text-sm sm:text-base cp-ink-muted">
            Search the web for recipes and import any result straight into a
            clean, fluff-free preview.
          </p>
        </div>

        <Link
          href="/import"
          className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl text-sm font-semibold cp-surface border cp-border cp-ink hover:bg-[var(--cp-surface-muted)] shrink-0"
        >
          <Link2 className="w-4 h-4" />
          Paste URL Manually
        </Link>
      </div>

      {/* Search Bar & Quick Filters */}
      <div className="space-y-3">
        <form onSubmit={handleSearchSubmit} className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-5 h-5 cp-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search recipes (e.g. lemon garlic chicken, gluten-free brownies)…"
              aria-label="Search web recipes"
              className="w-full min-h-[50px] pl-11 pr-10 rounded-2xl border cp-border cp-surface cp-ink text-base"
            />
            {searchInput || activeCategory || pantryActive ? (
              <button
                type="button"
                onClick={handleClearSearch}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl hover:bg-[var(--cp-surface-muted)] cp-ink-muted cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            ) : null}
          </div>
          <Button type="submit" size="md" className="sm:px-6" disabled={loading}>
            <Search className="w-4 h-4" />
            Search
          </Button>
        </form>

        <div className="flex items-center gap-2 overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible">
          <Chip
            active={pantryActive}
            onClick={() => void handleUseMyPantry()}
            disabled={pantryLoading}
            className="shrink-0"
          >
            <PackageCheck className="w-4 h-4" />
            {pantryLoading ? 'Reading Pantry…' : 'Use My Pantry'}
          </Chip>

          {QUICK_FILTERS.map((filter) => (
            <Chip
              key={filter.slug}
              active={activeCategory === filter.slug}
              onClick={() => handleCategoryClick(filter.slug)}
              className="shrink-0"
            >
              {filter.label}
            </Chip>
          ))}
        </div>
      </div>

      {/* Empty Pantry Inline Hint */}
      {pantryHint ? (
        <div className="p-4 rounded-2xl cp-surface border cp-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-sm sm:text-base cp-ink">
            <PackageCheck className="w-5 h-5 cp-accent-text shrink-0 mt-0.5" />
            <span>{pantryHint}</span>
          </div>
          <Link
            href="/pantry"
            className="inline-flex items-center justify-center min-h-[40px] px-4 rounded-xl text-sm font-semibold cp-pantry-badge shrink-0"
          >
            Go to Pantry
          </Link>
        </div>
      ) : null}

      {/* Rate-limit or Error Banner */}
      {error ? (
        <div className="space-y-2">
          <ErrorBanner
            message={
              isRateLimited
                ? `${error} You can retry in a few seconds or paste a recipe URL directly.`
                : error
            }
            onRetry={handleRetry}
          />
          <div className="flex justify-end">
            <Link
              href="/import"
              className="text-sm font-semibold cp-accent-text hover:underline inline-flex items-center gap-1"
            >
              <Link2 className="w-4 h-4" />
              Open Manual Import
            </Link>
          </div>
        </div>
      ) : null}

      {/* Non-blocking Catalog Fallback Info Banner */}
      {!loading && !error && fallbackReason ? (
        <div
          role="status"
          className="p-3.5 sm:p-4 rounded-2xl cp-surface-muted border cp-border flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 text-sm cp-ink">
            <Info className="w-4 h-4 cp-accent-text shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-medium">{fallbackReason}</p>
              <p className="text-xs cp-ink-muted">
                Tip: Configure <code className="font-mono">SEARXNG_URL</code>{' '}
                (or <code className="font-mono">BRAVE_SEARCH_API_KEY</code>) for
                full web recipe search.
              </p>
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleRetry}
            className="shrink-0 self-start sm:self-center"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry Web Search
          </Button>
        </div>
      ) : null}

      {/* Main Content */}
      {loading ? (
        <div className="space-y-4">
          <div className="h-6 w-52 rounded-lg cp-surface-muted animate-pulse" />
          <DiscoverSkeletonGrid count={6} />
        </div>
      ) : mode === 'search' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg sm:text-xl font-bold cp-ink">
                {activeQuery
                  ? `Results for "${activeQuery}"`
                  : `${
                      QUICK_FILTERS.find((f) => f.slug === activeCategory)
                        ?.label ?? 'Recipe'
                    } Ideas`}
              </h2>
              <p className="text-xs sm:text-sm cp-ink-muted">
                {items.length} clean recipe {items.length === 1 ? 'link' : 'links'}
                {provider ? ` via ${formatProviderLabel(provider)}` : ''}
              </p>
            </div>

            <Button variant="ghost" size="sm" onClick={handleClearSearch}>
              Back to Recommendations
            </Button>
          </div>

          {items.length === 0 ? (
            <EmptyState
              icon={<Search className="w-7 h-7" />}
              title="No recipe links found"
              description="Try a simpler dish name or pick one of the quick dietary filters below."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  {QUICK_FILTERS.slice(0, 4).map((f) => (
                    <Chip
                      key={f.slug}
                      onClick={() => handleCategoryClick(f.slug)}
                    >
                      {f.label}
                    </Chip>
                  ))}
                </div>
              }
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {items.map((item) => (
                <DiscoverResultCard key={item.normalizedUrl} item={item} />
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg sm:text-xl font-bold cp-ink">
                Fresh Ideas for Your Kitchen
              </h2>
              <p className="text-xs sm:text-sm cp-ink-muted">
                Curated picks you can preview and save in one tap
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void fetchDiscover({ refresh: true })}
            >
              <RefreshCw className="w-4 h-4" />
              Refresh Ideas
            </Button>
          </div>

          {sections.length === 0 && !error ? (
            <EmptyState
              icon={<Compass className="w-7 h-7" />}
              title="No recommendations loaded"
              description="Try searching above or refreshing ideas."
              action={
                <Button onClick={() => void fetchDiscover({ refresh: true })}>
                  <RefreshCw className="w-4 h-4" />
                  Try Again
                </Button>
              }
            />
          ) : (
            sections.map((section) => (
              <section key={section.id} className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-lg font-bold cp-ink">{section.title}</h3>
                  <button
                    type="button"
                    onClick={() => handleCategoryClick(section.id)}
                    className="text-sm font-semibold cp-accent-text hover:underline cursor-pointer"
                  >
                    See more
                  </button>
                </div>

                {section.items.length === 0 ? (
                  <p className="text-sm cp-ink-muted">
                    No links returned for this shelf right now.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {section.items.map((item) => (
                      <DiscoverResultCard
                        key={`${section.id}:${item.normalizedUrl}`}
                        item={item}
                      />
                    ))}
                  </div>
                )}
              </section>
            ))
          )}
        </div>
      )}
    </div>
  );
}
