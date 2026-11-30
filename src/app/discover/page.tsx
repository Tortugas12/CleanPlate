'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  ExternalLink,
  Globe,
  Info,
  Link2,
  Loader2,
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
import { useHouseholdSync } from '@/hooks/useHouseholdSync';
import type { ExtractionJobSummary } from '@/server/extract/jobRunner';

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
  enriching?: boolean;
  rateLimited?: boolean;
  fallbackUsed?: boolean;
  fallbackReason?: string | null;
  errorCode?: string;
  message?: string | null;
  items?: DiscoverCardItem[];
  sections?: DiscoverSection[];
  error?: string;
}

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'si',
]);

function normalizeUrlClient(rawUrl?: string | null): string | null {
  if (!rawUrl) return null;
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
      if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) {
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

function getDiscoverImageSrc(
  imageUrl?: string,
  pageUrl?: string,
): string | null {
  if (!imageUrl) return null;
  const trimmed = imageUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    const refParam = pageUrl ? `&ref=${encodeURIComponent(pageUrl)}` : '';
    return `/api/discover/image?url=${encodeURIComponent(trimmed)}${refParam}`;
  }
  return trimmed;
}

function DiscoverResultCard({
  item,
  job,
  queuing,
  onQueueImport,
}: {
  item: DiscoverCardItem;
  job?: ExtractionJobSummary;
  queuing: boolean;
  onQueueImport: (item: DiscoverCardItem) => void;
}) {
  const proxiedSrc = getDiscoverImageSrc(item.imageUrl, item.url);
  const [imgState, setImgState] = useState<{
    baseSrc: string;
    retried: boolean;
    failed: boolean;
  } | null>(null);
  const retryTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
      }
    };
  }, [proxiedSrc]);

  const currentState =
    proxiedSrc && imgState?.baseSrc === proxiedSrc ? imgState : null;
  const showThumbnail = Boolean(proxiedSrc) && !currentState?.failed;
  const effectiveImgSrc =
    proxiedSrc && currentState?.retried ? `${proxiedSrc}&retry=1` : proxiedSrc;

  function handleImgError() {
    if (!proxiedSrc) return;
    if (!currentState?.retried) {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
      }
      retryTimerRef.current = window.setTimeout(() => {
        retryTimerRef.current = null;
        setImgState({ baseSrc: proxiedSrc, retried: true, failed: false });
      }, 400);
    } else {
      setImgState({ baseSrc: proxiedSrc, retried: true, failed: true });
    }
  }

  return (
    <Card className="flex flex-col justify-between gap-4 hover:border-[#D95D39]/50 transition-colors">
      <div className="space-y-3">
        <div className="aspect-[16/10] w-full overflow-hidden rounded-xl cp-surface-muted border cp-border">
          {showThumbnail && effectiveImgSrc ? (
            <img
              src={effectiveImgSrc}
              alt={item.title}
              loading="lazy"
              onError={handleImgError}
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
        ) : queuing || job?.status === 'queued' ? (
          <button
            type="button"
            disabled
            className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl text-sm font-semibold cp-surface-muted border cp-border cp-ink-muted opacity-80 cursor-not-allowed"
          >
            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            Queued…
          </button>
        ) : job?.status === 'running' ? (
          <button
            type="button"
            disabled
            className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl text-sm font-semibold cp-accent-soft border border-current/15 cursor-not-allowed"
          >
            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            Extracting…
          </button>
        ) : job?.status === 'completed' ? (
          <Link
            href={`/import?job=${encodeURIComponent(job.id)}`}
            className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl text-sm font-semibold cp-pantry-badge border border-current/15 transition-opacity hover:opacity-90"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            Ready to Review
          </Link>
        ) : job?.status === 'needs_manual_text' || job?.status === 'failed' ? (
          <Link
            href={`/import?job=${encodeURIComponent(job.id)}`}
            className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl text-sm font-semibold cp-surface-muted border cp-border cp-ink hover:opacity-90"
          >
            <AlertTriangle className="w-4 h-4 cp-accent-text shrink-0" />
            Needs Review
          </Link>
        ) : (
          <button
            type="button"
            onClick={() => onQueueImport(item)}
            className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl text-sm font-semibold cp-accent-bg shadow-xs transition-colors cursor-pointer"
          >
            <Sparkles className="w-4 h-4 shrink-0" />
            Queue Import
          </button>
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

  const [jobs, setJobs] = useState<ExtractionJobSummary[]>([]);
  const [queuingUrls, setQueuingUrls] = useState<Set<string>>(() => new Set());
  const [queueNotice, setQueueNotice] = useState<string | null>(null);

  const requestTokenRef = useRef(0);
  const enrichTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const clearEnrichTimer = useCallback(() => {
    if (enrichTimerRef.current !== null) {
      window.clearTimeout(enrichTimerRef.current);
      enrichTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearEnrichTimer();
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, [clearEnrichTimer]);

  const refreshJobs = useCallback(async () => {
    try {
      const res = await fetch('/api/extract/jobs', { cache: 'no-store' });
      if (res.status === 401 || !res.ok) return;
      const data = (await res.json()) as { jobs?: ExtractionJobSummary[] };
      if (Array.isArray(data.jobs)) {
        setJobs(data.jobs);
      }
    } catch {
      // ignore transient network errors
    }
  }, []);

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
      opts?: {
        q?: string;
        category?: string | null;
        token?: number;
        allowEnrichRefresh?: boolean;
      },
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
        const initialItems = data.items ?? [];
        setItems(initialItems);

        // Bounded multi-poll loop while background thumbnail enrichment is still running
        const hasMissingImages = initialItems.some((item) => !item.imageUrl);
        if (
          data.enriching &&
          hasMissingImages &&
          opts?.allowEnrichRefresh &&
          opts.token !== undefined
        ) {
          const expectedToken = opts.token;
          const MAX_ENRICH_POLLS = 5;
          const ENRICH_POLL_INTERVAL_MS = 1500;
          clearEnrichTimer();

          const schedulePoll = (attempt: number) => {
            if (attempt > MAX_ENRICH_POLLS) return;
            enrichTimerRef.current = window.setTimeout(() => {
              enrichTimerRef.current = null;
              if (requestTokenRef.current !== expectedToken) return;
              void queryDiscover({
                q: opts.q,
                category: opts.category,
                refresh: false,
              })
                .then((refreshed) => {
                  if (
                    requestTokenRef.current !== expectedToken ||
                    !refreshed ||
                    (refreshed as { _ok?: boolean })._ok === false
                  ) {
                    return;
                  }
                  if (refreshed.mode === 'search' && refreshed.items) {
                    setItems(refreshed.items);
                    const stillMissing = refreshed.items.some(
                      (item) => !item.imageUrl,
                    );
                    if (refreshed.enriching && stillMissing) {
                      schedulePoll(attempt + 1);
                    }
                  }
                })
                .catch(() => undefined);
            }, ENRICH_POLL_INTERVAL_MS);
          };

          schedulePoll(1);
        }
      } else {
        setMode('recommendations');
        setSections(data.sections ?? []);
      }
    },
    [clearEnrichTimer, queryDiscover],
  );

  const fetchDiscover = useCallback(
    async (opts: {
      q?: string;
      category?: string | null;
      refresh?: boolean;
      silent?: boolean;
    }) => {
      const token = ++requestTokenRef.current;
      clearEnrichTimer();

      if (!opts.silent) {
        setLoading(true);
        setError(null);
        setIsRateLimited(false);
        setFallbackReason(null);
      }

      try {
        const data = await queryDiscover(opts);
        if (requestTokenRef.current !== token) return;
        applyDiscoverResponse(data, {
          q: opts.q,
          category: opts.category,
          token,
          allowEnrichRefresh: !opts.silent,
        });
      } catch {
        if (requestTokenRef.current !== token) return;
        if (!opts.silent) {
          setError('Network error while searching for recipes.');
        }
      } finally {
        if (requestTokenRef.current === token && !opts.silent) {
          setLoading(false);
        }
      }
    },
    [applyDiscoverResponse, clearEnrichTimer, queryDiscover],
  );

  useEffect(() => {
    const token = ++requestTokenRef.current;
    const jobsTimer = window.setTimeout(() => {
      void refreshJobs();
    }, 0);
    queryDiscover({})
      .then((data) => {
        if (requestTokenRef.current !== token) return;
        applyDiscoverResponse(data, { token, allowEnrichRefresh: false });
        setLoading(false);
      })
      .catch(() => {
        if (requestTokenRef.current !== token) return;
        setError('Network error while searching for recipes.');
        setLoading(false);
      });
    return () => {
      window.clearTimeout(jobsTimer);
    };
  }, [applyDiscoverResponse, queryDiscover, refreshJobs]);

  useHouseholdSync(['extract_job_updated', 'recipes'], () => {
    void refreshJobs();
    if (mode === 'search' && (activeQuery || activeCategory)) {
      void fetchDiscover({
        q: activeQuery,
        category: activeCategory,
        silent: true,
      });
    } else {
      void fetchDiscover({ silent: true });
    }
  });

  const jobByNormalizedUrl = useMemo(() => {
    const map = new Map<string, ExtractionJobSummary>();
    for (const job of jobs) {
      if (job.sourceType !== 'url' || job.status === 'cancelled') continue;
      const norm = normalizeUrlClient(job.sourceUrl || job.sourceLabel);
      if (!norm) continue;
      if (!map.has(norm)) {
        map.set(norm, job);
      }
    }
    return map;
  }, [jobs]);

  const handleQueueImport = useCallback(
    async (item: DiscoverCardItem) => {
      setQueuingUrls((prev) => {
        const next = new Set(prev);
        next.add(item.normalizedUrl);
        return next;
      });
      setError(null);

      try {
        const res = await fetch('/api/extract/jobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: item.url }),
        });

        if (res.status === 401) {
          router.push('/login');
          return;
        }

        const data = (await res.json()) as {
          job?: ExtractionJobSummary;
          error?: string;
        };

        if (!res.ok || !data.job) {
          setError(data.error || 'Could not queue recipe import.');
          return;
        }

        setJobs((prev) => [data.job!, ...prev.filter((j) => j.id !== data.job!.id)]);
        setQueueNotice(
          `Queued "${item.title}" in the background — keep browsing or review it on Import when ready.`,
        );
        if (noticeTimerRef.current !== null) {
          window.clearTimeout(noticeTimerRef.current);
        }
        noticeTimerRef.current = window.setTimeout(() => {
          setQueueNotice(null);
          noticeTimerRef.current = null;
        }, 4500);
      } catch {
        setError('Network error while queueing recipe import.');
      } finally {
        setQueuingUrls((prev) => {
          const next = new Set(prev);
          next.delete(item.normalizedUrl);
          return next;
        });
      }
    },
    [router],
  );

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
            Search the web for recipes and queue imports in the background without
            leaving this page.
          </p>
        </div>

        <Link
          href="/import"
          className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl text-sm font-semibold cp-surface border cp-border cp-ink hover:bg-[var(--cp-surface-muted)] shrink-0"
        >
          <Link2 className="w-4 h-4" />
          Import Queue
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

      {/* Queue Confirmation Toast */}
      {queueNotice ? (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-3 px-4 py-3 rounded-2xl cp-pantry-badge text-sm font-semibold"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{queueNotice}</span>
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <Link
              href="/import"
              className="underline font-bold whitespace-nowrap"
            >
              View Queue
            </Link>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => setQueueNotice(null)}
              className="p-1 rounded-lg hover:opacity-80 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      ) : null}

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
                <DiscoverResultCard
                  key={item.normalizedUrl}
                  item={item}
                  job={jobByNormalizedUrl.get(item.normalizedUrl)}
                  queuing={queuingUrls.has(item.normalizedUrl)}
                  onQueueImport={(card) => void handleQueueImport(card)}
                />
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
                Curated picks you can queue in one tap and review whenever ready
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
                        job={jobByNormalizedUrl.get(item.normalizedUrl)}
                        queuing={queuingUrls.has(item.normalizedUrl)}
                        onQueueImport={(card) => void handleQueueImport(card)}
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
