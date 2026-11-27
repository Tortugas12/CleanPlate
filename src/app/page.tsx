'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  BookOpen,
  Clock,
  Heart,
  Link2,
  PackageCheck,
  Plus,
  Search,
  UtensilsCrossed,
} from 'lucide-react';
import {
  Chip,
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
} from '@/components/ui';
import { computeRecipePantryMatch } from '@/domain/pantryMatch';
import type { PantryItemRecord, RecipeRecord } from '@/domain/types';
import { useHouseholdSync } from '@/hooks/useHouseholdSync';
import { readOfflineCache, writeOfflineCache } from '@/hooks/useOfflineCache';

export default function RecipeLibraryPage() {
  const router = useRouter();
  const [recipes, setRecipes] = useState<RecipeRecord[]>([]);
  const [pantryItems, setPantryItems] = useState<PantryItemRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [pantrySort, setPantrySort] = useState(false);

  const fetchLibrary = useCallback(async () => {
    const [recRes, panRes] = await Promise.all([
      fetch('/api/recipes', { cache: 'no-store' }),
      fetch('/api/pantry', { cache: 'no-store' }),
    ]);

    if (recRes.status === 401 || panRes.status === 401) {
      router.push('/login');
      return null;
    }
    if (!recRes.ok) {
      throw new Error('Could not load recipes');
    }

    const recData = (await recRes.json()) as { recipes: RecipeRecord[] };
    const panData = panRes.ok
      ? ((await panRes.json()) as { items: PantryItemRecord[] })
      : { items: [] };

    writeOfflineCache('recipes', recData.recipes);
    writeOfflineCache('pantry', panData.items);

    return { recipes: recData.recipes, pantry: panData.items };
  }, [router]);

  const reload = useCallback(async () => {
    setError(null);
    try {
      const result = await fetchLibrary();
      if (result) {
        setRecipes(result.recipes);
        setPantryItems(result.pantry);
      }
    } catch (err) {
      const cachedRecipes = readOfflineCache<RecipeRecord[]>('recipes');
      const cachedPantry = readOfflineCache<PantryItemRecord[]>('pantry');
      if (cachedRecipes) {
        setRecipes(cachedRecipes);
        setPantryItems(cachedPantry || []);
      } else {
        setError(err instanceof Error ? err.message : 'Unable to load recipes');
      }
    } finally {
      setLoading(false);
    }
  }, [fetchLibrary]);

  useEffect(() => {
    let active = true;
    fetchLibrary()
      .then((result) => {
        if (!active || !result) return;
        setRecipes(result.recipes);
        setPantryItems(result.pantry);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        const cachedRecipes = readOfflineCache<RecipeRecord[]>('recipes');
        const cachedPantry = readOfflineCache<PantryItemRecord[]>('pantry');
        if (cachedRecipes) {
          setRecipes(cachedRecipes);
          setPantryItems(cachedPantry || []);
        } else {
          setError(err instanceof Error ? err.message : 'Unable to load recipes');
        }
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchLibrary]);

  useHouseholdSync(['recipes', 'pantry'], () => {
    void reload();
  });

  const inStockSet = useMemo(() => {
    return new Set(
      pantryItems.filter((p) => p.inStock).map((p) => p.normalizedName),
    );
  }, [pantryItems]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of recipes) {
      for (const tag of r.tags) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([tag]) => tag);
  }, [recipes]);

  const enrichedRecipes = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = recipes
      .map((recipe) => ({
        recipe,
        match: computeRecipePantryMatch(recipe.ingredients, inStockSet),
      }))
      .filter(({ recipe }) => {
        if (favoritesOnly && !recipe.isFavorite) return false;
        if (selectedTag && !recipe.tags.includes(selectedTag)) return false;
        if (q) {
          const inTitle = recipe.title.toLowerCase().includes(q);
          const inIngs = recipe.ingredients.some((i) =>
            i.name.toLowerCase().includes(q),
          );
          const inTags = recipe.tags.some((t) => t.toLowerCase().includes(q));
          if (!inTitle && !inIngs && !inTags) return false;
        }
        return true;
      });

    if (pantrySort) {
      list.sort((a, b) => b.match.coverage - a.match.coverage);
    }

    return list;
  }, [recipes, inStockSet, favoritesOnly, selectedTag, query, pantrySort]);

  return (
    <div className="space-y-6">
      {/* Header + Primary CTAs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold cp-ink">Recipes</h1>
          <p className="text-sm sm:text-base cp-ink-muted">
            {recipes.length > 0
              ? `${recipes.length} saved in your household cookbook`
              : 'Your zero-fluff household cookbook'}
          </p>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <Link
            href="/import"
            className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-xl font-semibold cp-accent-bg shadow-xs"
          >
            <Link2 className="w-4 h-4" />
            Import Link
          </Link>
          <Link
            href="/recipes/new"
            className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-xl font-semibold cp-surface border cp-border cp-ink hover:bg-[var(--cp-surface-muted)]"
          >
            <Plus className="w-4 h-4" />
            Add Manual
          </Link>
        </div>
      </div>

      {/* Search & Filter Bar */}
      <div className="space-y-3">
        <div className="relative">
          <Search className="w-5 h-5 cp-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search recipes by title, ingredient, or tag…"
            aria-label="Search recipes"
            className="w-full min-h-[50px] pl-11 pr-4 rounded-2xl border cp-border cp-surface cp-ink text-base"
          />
        </div>

        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <Chip
            active={favoritesOnly}
            onClick={() => setFavoritesOnly((v) => !v)}
          >
            <Heart className="w-4 h-4" />
            Favorites
          </Chip>
          <Chip active={pantrySort} onClick={() => setPantrySort((v) => !v)}>
            <PackageCheck className="w-4 h-4" />
            Can Make Now
          </Chip>
          {allTags.map((tag) => (
            <Chip
              key={tag}
              active={selectedTag === tag}
              onClick={() =>
                setSelectedTag((prev) => (prev === tag ? null : tag))
              }
            >
              {tag}
            </Chip>
          ))}
        </div>
      </div>

      {error ? <ErrorBanner message={error} onRetry={reload} /> : null}

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : enrichedRecipes.length === 0 ? (
        recipes.length === 0 ? (
          <EmptyState
            icon={<BookOpen className="w-7 h-7" />}
            title="Your cookbook is empty"
            description="Paste any recipe website or YouTube/TikTok/Instagram video link and CleanPlate will strip all the fluff into clean steps."
            action={
              <>
                <Link
                  href="/import"
                  className="inline-flex items-center justify-center gap-2 min-h-[48px] px-5 rounded-xl font-semibold cp-accent-bg"
                >
                  <Link2 className="w-4 h-4" />
                  Import First Recipe
                </Link>
                <Link
                  href="/recipes/new"
                  className="inline-flex items-center justify-center gap-2 min-h-[48px] px-5 rounded-xl font-semibold cp-surface border cp-border cp-ink"
                >
                  <Plus className="w-4 h-4" />
                  Add Manually
                </Link>
              </>
            }
          />
        ) : (
          <EmptyState
            icon={<Search className="w-7 h-7" />}
            title="No matching recipes"
            description="Try clearing your search or tag filters."
            action={
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setSelectedTag(null);
                  setFavoritesOnly(false);
                }}
                className="min-h-[44px] px-4 rounded-xl font-semibold cp-surface border cp-border cp-ink cursor-pointer"
              >
                Reset Filters
              </button>
            }
          />
        )
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
          {enrichedRecipes.map(({ recipe, match }) => {
            const totalMinutes =
              (recipe.prepMinutes || 0) + (recipe.cookMinutes || 0);
            return (
              <Link
                key={recipe.id}
                href={`/recipes/${recipe.id}`}
                className="group cp-surface border cp-border rounded-2xl overflow-hidden flex flex-col hover:border-[#D95D39]/60 transition-colors shadow-2xs"
              >
                <div className="aspect-[16/10] cp-surface-muted relative overflow-hidden">
                  {recipe.imagePath ? (
                    <img
                      src={`/api/images/${encodeURIComponent(recipe.imagePath)}`}
                      alt={recipe.title}
                      className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center cp-ink-muted/40">
                      <UtensilsCrossed className="w-10 h-10" />
                    </div>
                  )}

                  {recipe.isFavorite ? (
                    <span
                      aria-label="Favorite"
                      className="absolute top-2.5 right-2.5 w-9 h-9 rounded-full bg-black/55 text-white flex items-center justify-center"
                    >
                      <Heart className="w-4 h-4 fill-[#D95D39] text-[#D95D39]" />
                    </span>
                  ) : null}

                  {match.totalCount > 0 ? (
                    <span
                      className={`absolute bottom-2.5 left-2.5 px-2.5 py-1 rounded-full text-xs font-bold shadow-xs ${
                        match.coverage >= 0.75
                          ? 'bg-[#2E7D5B] text-white'
                          : 'bg-black/65 text-white'
                      }`}
                    >
                      {match.haveCount}/{match.totalCount} in Pantry
                    </span>
                  ) : null}
                </div>

                <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                  <div className="space-y-1.5">
                    <h2 className="text-lg font-bold cp-ink line-clamp-2 leading-snug">
                      {recipe.title}
                    </h2>
                    <div className="flex flex-wrap items-center gap-3 text-xs sm:text-sm cp-ink-muted">
                      {totalMinutes > 0 ? (
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5" />
                          {totalMinutes} min
                        </span>
                      ) : null}
                      <span>{recipe.servings} servings</span>
                      <span>{recipe.ingredients.length} ingredients</span>
                    </div>
                  </div>

                  {recipe.tags.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {recipe.tags.slice(0, 3).map((tag) => (
                        <span
                          key={tag}
                          className="px-2.5 py-0.5 rounded-full text-xs font-medium cp-surface-muted cp-ink-muted"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
