'use client';

import React, { use, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ChefHat,
  Clock,
  ExternalLink,
  Folder,
  Heart,
  Minus,
  Pencil,
  Plus,
  ShoppingCart,
  Trash2,
  WheatOff,
} from 'lucide-react';
import {
  Button,
  Card,
  ErrorBanner,
  LoadingSkeleton,
} from '@/components/ui';
import { FolderPickerModal } from '@/components/FolderPickerModal';
import { IngredientRow } from '@/components/IngredientRow';
import {
  getEffectiveIngredients,
  hasGlutenFreeAdaptation,
} from '@/domain/glutenFree';
import { computeRecipePantryMatch } from '@/domain/pantryMatch';
import { scaleQuantity } from '@/domain/scaling';
import type {
  FolderRecord,
  PantryItemRecord,
  RecipeRecord,
  UnitSystem,
} from '@/domain/types';
import { useHouseholdSync } from '@/hooks/useHouseholdSync';
import { usePreferences } from '@/hooks/usePreferences';
import { readOfflineCache, writeOfflineCache } from '@/hooks/useOfflineCache';

export default function RecipeDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();
  const { prefs } = usePreferences();

  const [recipe, setRecipe] = useState<RecipeRecord | null>(null);
  const [pantryItems, setPantryItems] = useState<PantryItemRecord[]>([]);
  const [folders, setFolders] = useState<FolderRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [servingsOverride, setServingsOverride] = useState<number | null>(null);
  const [unitOverride, setUnitOverride] = useState<UnitSystem | null>(null);
  const [recipeViewOverride, setRecipeViewOverride] = useState<
    'gf' | 'original' | null
  >(null);
  const [addingGroceries, setAddingGroceries] = useState(false);
  const [groceryNotice, setGroceryNotice] = useState<string | null>(null);
  const [foldersOpen, setFoldersOpen] = useState(false);

  const unitSystem = unitOverride ?? prefs.unitSystem;
  const targetServings = servingsOverride ?? recipe?.servings ?? 4;
  const hasGf = useMemo(
    () => (recipe ? hasGlutenFreeAdaptation(recipe) : false),
    [recipe],
  );
  const recipeView: 'gf' | 'original' = hasGf
    ? (recipeViewOverride ?? 'gf')
    : 'original';

  const fetchDetail = useCallback(async () => {
    const [recRes, panRes, folRes] = await Promise.all([
      fetch(`/api/recipes/${id}`, { cache: 'no-store' }),
      fetch('/api/pantry', { cache: 'no-store' }),
      fetch('/api/folders', { cache: 'no-store' }),
    ]);

    if (recRes.status === 401) {
      router.push('/login');
      return null;
    }
    if (recRes.status === 404) {
      throw new Error('Recipe not found');
    }
    if (!recRes.ok) {
      throw new Error('Could not load recipe');
    }

    const recData = (await recRes.json()) as { recipe: RecipeRecord };
    const panData = panRes.ok
      ? ((await panRes.json()) as { items: PantryItemRecord[] })
      : { items: [] };
    const folData = folRes.ok
      ? ((await folRes.json()) as { folders: FolderRecord[] })
      : { folders: [] };

    writeOfflineCache(`recipe:${id}`, recData.recipe);
    writeOfflineCache('pantry', panData.items);
    writeOfflineCache('folders', folData.folders);

    return {
      recipe: recData.recipe,
      pantry: panData.items,
      folders: folData.folders,
    };
  }, [id, router]);

  useEffect(() => {
    let active = true;
    fetchDetail()
      .then((res) => {
        if (!active || !res) return;
        setRecipe(res.recipe);
        setPantryItems(res.pantry);
        setFolders(res.folders);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        const cached = readOfflineCache<RecipeRecord>(`recipe:${id}`);
        const cachedPantry = readOfflineCache<PantryItemRecord[]>('pantry');
        const cachedFolders = readOfflineCache<FolderRecord[]>('folders');
        if (cached) {
          setRecipe(cached);
          setPantryItems(cachedPantry || []);
          setFolders(cachedFolders || []);
        } else {
          setError(err instanceof Error ? err.message : 'Unable to load recipe');
        }
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchDetail, id]);

  useHouseholdSync(['recipes', 'folders'], () => {
    void fetchDetail()
      .then((res) => {
        if (!res) return;
        setRecipe(res.recipe);
        setPantryItems(res.pantry);
        setFolders(res.folders);
      })
      .catch(() => undefined);
  });

  const inStockSet = useMemo(
    () => new Set(pantryItems.filter((p) => p.inStock).map((p) => p.normalizedName)),
    [pantryItems],
  );

  const effectiveIngredients = useMemo(
    () => (recipe ? getEffectiveIngredients(recipe.ingredients, recipeView) : []),
    [recipe, recipeView],
  );

  const pantryMatch = useMemo(() => {
    if (!recipe) {
      return {
        matchedIds: new Set<string>(),
        haveCount: 0,
        totalCount: 0,
        coverage: 0,
      };
    }
    return computeRecipePantryMatch(effectiveIngredients, inStockSet);
  }, [effectiveIngredients, recipe, inStockSet]);

  const assignedFolders = useMemo(() => {
    if (!recipe) return [];
    const assignedSet = new Set(recipe.folderIds ?? []);
    return folders.filter((f) => assignedSet.has(f.id));
  }, [folders, recipe]);

  async function toggleFavorite() {
    if (!recipe) return;
    const next = !recipe.isFavorite;
    setRecipe({ ...recipe, isFavorite: next });
    await fetch(`/api/recipes/${recipe.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isFavorite: next }),
    });
  }

  async function handleDelete() {
    if (!recipe) return;
    if (!window.confirm(`Delete "${recipe.title}"? This cannot be undone.`)) {
      return;
    }
    const res = await fetch(`/api/recipes/${recipe.id}`, { method: 'DELETE' });
    if (res.ok) {
      router.push('/');
      router.refresh();
    }
  }

  async function addMissingToGroceries() {
    if (!recipe) return;
    const missing = effectiveIngredients.filter(
      (ing) => !pantryMatch.matchedIds.has(ing.id),
    );
    if (missing.length === 0) {
      setGroceryNotice('You already have every ingredient in your Pantry!');
      return;
    }

    setAddingGroceries(true);
    setGroceryNotice(null);
    try {
      const res = await fetch('/api/groceries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: missing.map((ing) => ({
            name: ing.name,
            quantity: scaleQuantity(ing.quantity, recipe.servings, targetServings),
            unit: ing.unit,
            aisle: ing.aisle,
            sourceRecipeId: recipe.id,
          })),
        }),
      });
      if (!res.ok) throw new Error('Could not add to grocery list');
      setGroceryNotice(
        `Added ${missing.length} missing ${missing.length === 1 ? 'item' : 'items'} to Groceries.`,
      );
    } catch {
      setError('Failed to add missing ingredients to Groceries.');
    } finally {
      setAddingGroceries(false);
    }
  }

  if (loading) {
    return <LoadingSkeleton rows={4} />;
  }

  if (error || !recipe) {
    return (
      <div className="space-y-4">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm font-semibold cp-ink-muted hover:cp-ink"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Recipes
        </Link>
        <ErrorBanner message={error || 'Recipe not found'} />
      </div>
    );
  }

  const cookHref = `/recipes/${recipe.id}/cook?servings=${encodeURIComponent(
    String(targetServings),
  )}&units=${encodeURIComponent(unitSystem)}&view=${encodeURIComponent(recipeView)}`;

  const visibleIngredients =
    recipeView === 'original'
      ? recipe.ingredients.filter((ing) => !ing.isGfAddition)
      : recipe.ingredients;

  return (
    <div className="space-y-6 pb-20 md:pb-6">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/"
          className="inline-flex items-center gap-2 min-h-[44px] px-2 -ml-2 rounded-xl text-sm font-semibold cp-ink-muted hover:cp-ink"
        >
          <ArrowLeft className="w-4 h-4" />
          Recipes
        </Link>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setFoldersOpen(true)}
            aria-label="Manage recipe folders"
          >
            <Folder className="w-4 h-4 cp-accent-text" />
            <span className="hidden sm:inline">Folders</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={toggleFavorite}
            aria-label={recipe.isFavorite ? 'Remove favorite' : 'Add favorite'}
          >
            <Heart
              className={`w-4 h-4 ${
                recipe.isFavorite ? 'fill-[#D95D39] text-[#D95D39]' : ''
              }`}
            />
            <span className="hidden sm:inline">
              {recipe.isFavorite ? 'Favorited' : 'Favorite'}
            </span>
          </Button>
          <Link
            href={`/recipes/${recipe.id}/edit`}
            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 rounded-xl text-sm font-semibold cp-surface border cp-border cp-ink hover:bg-[var(--cp-surface-muted)]"
          >
            <Pencil className="w-4 h-4" />
            Edit
          </Link>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleDelete}
            aria-label="Delete recipe"
          >
            <Trash2 className="w-4 h-4 text-[#C62828] dark:text-[#ef5350]" />
          </Button>
        </div>
      </div>

      {/* Hero Header */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-3">
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight cp-ink leading-tight">
            {recipe.title}
          </h1>

          <div className="flex flex-wrap items-center gap-3 text-sm cp-ink-muted">
            {recipe.prepMinutes ? (
              <span className="inline-flex items-center gap-1.5">
                <Clock className="w-4 h-4" />
                Prep {recipe.prepMinutes}m
              </span>
            ) : null}
            {recipe.cookMinutes ? (
              <span className="inline-flex items-center gap-1.5">
                <Clock className="w-4 h-4" />
                Cook {recipe.cookMinutes}m
              </span>
            ) : null}
            {pantryMatch.totalCount > 0 ? (
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold cp-pantry-badge">
                {pantryMatch.haveCount}/{pantryMatch.totalCount} in Pantry
              </span>
            ) : null}
            {recipe.sourceUrl ? (
              <a
                href={recipe.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 underline hover:cp-ink"
              >
                Source
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            ) : null}
          </div>

          {assignedFolders.length > 0 || recipe.tags.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {assignedFolders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => setFoldersOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold cp-accent-soft cursor-pointer hover:opacity-90"
                >
                  <Folder className="w-3 h-3" />
                  {folder.name}
                </button>
              ))}
              {recipe.tags.map((tag) => (
                <span
                  key={tag}
                  className="px-3 py-1 rounded-full text-xs font-semibold cp-surface-muted cp-ink-muted"
                >
                  {tag}
                </span>
              ))}
            </div>
          ) : null}

          <div className="pt-2 flex flex-wrap gap-3">
            <Link
              href={cookHref}
              className="inline-flex items-center justify-center gap-2 min-h-[52px] px-6 rounded-xl text-base font-bold cp-accent-bg shadow-sm"
            >
              <ChefHat className="w-5 h-5" />
              Start Cooking
            </Link>
            <Button
              variant="secondary"
              disabled={addingGroceries}
              onClick={addMissingToGroceries}
            >
              <ShoppingCart className="w-4 h-4" />
              {addingGroceries ? 'Adding…' : 'Add Missing to Groceries'}
            </Button>
          </div>

          {groceryNotice ? (
            <p className="text-sm font-semibold cp-pantry-badge px-3.5 py-2 rounded-xl inline-block">
              {groceryNotice}
            </p>
          ) : null}
        </div>

        {recipe.imagePath ? (
          <div className="lg:col-span-5 aspect-[16/10] rounded-2xl overflow-hidden cp-surface-muted border cp-border">
            <img
              src={`/api/images/${encodeURIComponent(recipe.imagePath)}`}
              alt={recipe.title}
              className="w-full h-full object-cover"
            />
          </div>
        ) : null}
      </div>

      {/* Gluten-Free / Original Segmented Toggle */}
      {hasGf ? (
        <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-2xl cp-surface border cp-border">
          <div className="flex items-center gap-2 text-sm font-semibold cp-ink">
            <WheatOff className="w-4 h-4 cp-gf-text shrink-0" />
            <span>
              {recipeView === 'gf'
                ? 'Viewing Gluten-Free adaptation (original preserved)'
                : 'Viewing Original recipe'}
            </span>
          </div>
          <div
            className="inline-flex rounded-xl cp-surface-muted p-1 border cp-border"
            role="group"
            aria-label="Recipe version"
          >
            <button
              type="button"
              onClick={() => setRecipeViewOverride('gf')}
              aria-pressed={recipeView === 'gf'}
              className={`inline-flex items-center gap-1.5 px-3.5 min-h-[38px] rounded-lg text-xs sm:text-sm font-bold cursor-pointer transition-colors ${
                recipeView === 'gf'
                  ? 'cp-gf-badge shadow-2xs'
                  : 'cp-ink-muted hover:cp-ink'
              }`}
            >
              <WheatOff className="w-3.5 h-3.5" />
              Gluten-Free
            </button>
            <button
              type="button"
              onClick={() => setRecipeViewOverride('original')}
              aria-pressed={recipeView === 'original'}
              className={`px-3.5 min-h-[38px] rounded-lg text-xs sm:text-sm font-bold cursor-pointer transition-colors ${
                recipeView === 'original'
                  ? 'cp-surface cp-ink shadow-2xs'
                  : 'cp-ink-muted hover:cp-ink'
              }`}
            >
              Original
            </button>
          </div>
        </div>
      ) : null}

      {/* Responsive Split View: Single Column on Phone, Sticky Ingredients Left + Steps Right on Laptop */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
        {/* Ingredients Pane */}
        <Card className="md:col-span-5 md:sticky md:top-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b cp-border">
            <h2 className="text-xl font-bold cp-ink">Ingredients</h2>

            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-xl cp-surface-muted p-0.5 border cp-border">
                {(['us', 'metric'] as UnitSystem[]).map((sys) => (
                  <button
                    key={sys}
                    type="button"
                    onClick={() => setUnitOverride(sys)}
                    className={`px-3 min-h-[36px] rounded-lg text-xs font-bold uppercase cursor-pointer transition-colors ${
                      unitSystem === sys
                        ? 'cp-surface cp-ink shadow-2xs'
                        : 'cp-ink-muted'
                    }`}
                  >
                    {sys}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Servings Stepper */}
          <div className="flex items-center justify-between p-2.5 rounded-xl cp-surface-muted">
            <span className="text-sm font-semibold cp-ink pl-1">Servings</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Decrease servings"
                onClick={() =>
                  setServingsOverride(Math.max(1, targetServings - 1))
                }
                className="w-10 h-10 rounded-lg cp-surface border cp-border flex items-center justify-center cp-ink cursor-pointer"
              >
                <Minus className="w-4 h-4" />
              </button>
              <span className="w-10 text-center font-bold text-base cp-ink">
                {targetServings}
              </span>
              <button
                type="button"
                aria-label="Increase servings"
                onClick={() => setServingsOverride(targetServings + 1)}
                className="w-10 h-10 rounded-lg cp-surface border cp-border flex items-center justify-center cp-ink cursor-pointer"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="divide-y cp-border">
            {visibleIngredients.map((ing) => (
              <IngredientRow
                key={ing.id}
                ingredient={ing}
                baseServings={recipe.servings}
                targetServings={targetServings}
                unitSystem={unitSystem}
                viewMode={recipeView}
                inPantry={pantryMatch.matchedIds.has(ing.id)}
              />
            ))}
          </div>
        </Card>

        {/* Steps Pane */}
        <div className="md:col-span-7 space-y-4">
          <Card className="space-y-4">
            <h2 className="text-xl font-bold cp-ink pb-3 border-b cp-border">
              Instructions
            </h2>
            <ol className="space-y-5">
              {recipe.steps.map((step, idx) => (
                <li key={step.id} className="flex items-start gap-3.5">
                  <span className="w-8 h-8 rounded-full cp-accent-soft font-extrabold text-sm flex items-center justify-center shrink-0 mt-0.5">
                    {idx + 1}
                  </span>
                  <div className="flex-1 min-w-0 space-y-2">
                    <p className="text-base sm:text-lg leading-relaxed cp-ink">
                      {step.text}
                    </p>
                    {recipeView === 'gf' && step.gfNote?.trim() ? (
                      <div className="px-3.5 py-2.5 rounded-xl cp-gf-note text-sm sm:text-base leading-relaxed">
                        <span className="font-bold">GF Note: </span>
                        {step.gfNote}
                      </div>
                    ) : null}
                  </div>
                </li>
              ))}
            </ol>
          </Card>

          {recipe.notes ? (
            <Card className="space-y-2">
              <h2 className="text-base font-bold cp-ink">Kitchen Notes</h2>
              <p className="text-base cp-ink-muted whitespace-pre-wrap leading-relaxed">
                {recipe.notes}
              </p>
            </Card>
          ) : null}
        </div>
      </div>

      {/* Mobile Sticky Start Cooking CTA */}
      <div className="md:hidden fixed bottom-16 inset-x-0 px-4 py-2.5 bg-gradient-to-t from-[var(--cp-canvas)] via-[var(--cp-canvas)]/95 to-transparent pointer-events-none">
        <Link
          href={cookHref}
          className="pointer-events-auto w-full flex items-center justify-center gap-2 min-h-[52px] rounded-2xl text-base font-bold cp-accent-bg shadow-lg"
        >
          <ChefHat className="w-5 h-5" />
          Start Cooking
        </Link>
      </div>

      {/* Assign Folders Modal */}
      <FolderPickerModal
        open={foldersOpen}
        recipeId={recipe.id}
        recipeTitle={recipe.title}
        folders={folders}
        selectedFolderIds={recipe.folderIds ?? []}
        onClose={() => setFoldersOpen(false)}
        onChangeFolderIds={(_rid, nextIds) => {
          setRecipe((prev) => (prev ? { ...prev, folderIds: nextIds } : prev));
        }}
        onFolderCreated={(created) => {
          setFolders((prev) => [...prev, created]);
        }}
      />
    </div>
  );
}
