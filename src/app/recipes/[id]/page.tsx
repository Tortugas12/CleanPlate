'use client';

import React, { use, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Check,
  ChefHat,
  Clock,
  ExternalLink,
  Folder,
  FolderPlus,
  Heart,
  Minus,
  Pencil,
  Plus,
  ShoppingCart,
  Trash2,
} from 'lucide-react';
import {
  Button,
  Card,
  ErrorBanner,
  LoadingSkeleton,
  Modal,
} from '@/components/ui';
import { IngredientRow } from '@/components/IngredientRow';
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
  const [addingGroceries, setAddingGroceries] = useState(false);
  const [groceryNotice, setGroceryNotice] = useState<string | null>(null);

  const [foldersOpen, setFoldersOpen] = useState(false);
  const [savingFolders, setSavingFolders] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [folderError, setFolderError] = useState<string | null>(null);

  const unitSystem = unitOverride ?? prefs.unitSystem;
  const targetServings = servingsOverride ?? recipe?.servings ?? 4;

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

  const pantryMatch = useMemo(() => {
    if (!recipe) {
      return {
        matchedIds: new Set<string>(),
        haveCount: 0,
        totalCount: 0,
        coverage: 0,
      };
    }
    return computeRecipePantryMatch(recipe.ingredients, inStockSet);
  }, [recipe, inStockSet]);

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

  async function toggleRecipeFolder(folderId: string) {
    if (!recipe) return;
    const current = recipe.folderIds ?? [];
    const nextIds = current.includes(folderId)
      ? current.filter((fid) => fid !== folderId)
      : [...current, folderId];

    setRecipe({ ...recipe, folderIds: nextIds });
    setSavingFolders(true);
    setFolderError(null);
    try {
      const res = await fetch(`/api/recipes/${recipe.id}/folders`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderIds: nextIds }),
      });
      if (!res.ok) {
        setRecipe({ ...recipe, folderIds: current });
        setFolderError('Could not update folders.');
        return;
      }
      const data = (await res.json()) as { folderIds: string[] };
      setRecipe((prev) => (prev ? { ...prev, folderIds: data.folderIds } : prev));
    } catch {
      setRecipe({ ...recipe, folderIds: current });
      setFolderError('Network error while updating folders.');
    } finally {
      setSavingFolders(false);
    }
  }

  async function handleCreateAndAssignFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!recipe) return;
    const trimmed = newFolderName.trim();
    if (!trimmed) return;

    setSavingFolders(true);
    setFolderError(null);
    try {
      const res = await fetch('/api/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = (await res.json()) as { folder?: FolderRecord; error?: string };
      if (!res.ok || !data.folder) {
        setFolderError(data.error || 'Could not create folder.');
        return;
      }
      const created = data.folder;
      setFolders((prev) => [...prev, created]);
      setNewFolderName('');

      const nextIds = [...(recipe.folderIds ?? []), created.id];
      const assignRes = await fetch(`/api/recipes/${recipe.id}/folders`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderIds: nextIds }),
      });
      if (assignRes.ok) {
        const assigned = (await assignRes.json()) as { folderIds: string[] };
        setRecipe((prev) =>
          prev ? { ...prev, folderIds: assigned.folderIds } : prev,
        );
      }
    } catch {
      setFolderError('Network error while creating folder.');
    } finally {
      setSavingFolders(false);
    }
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
    const missing = recipe.ingredients.filter(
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
  )}&units=${encodeURIComponent(unitSystem)}`;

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
            onClick={() => {
              setFolderError(null);
              setFoldersOpen(true);
            }}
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
            {recipe.ingredients.map((ing) => (
              <IngredientRow
                key={ing.id}
                ingredient={ing}
                baseServings={recipe.servings}
                targetServings={targetServings}
                unitSystem={unitSystem}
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
                  <p className="text-base sm:text-lg leading-relaxed cp-ink">
                    {step.text}
                  </p>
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
      <Modal
        open={foldersOpen}
        title="Assign Folders"
        onClose={() => {
          setFoldersOpen(false);
          setFolderError(null);
        }}
      >
        <div className="space-y-4">
          {folderError ? (
            <ErrorBanner
              message={folderError}
              onDismiss={() => setFolderError(null)}
            />
          ) : null}

          <p className="text-sm cp-ink-muted">
            Tap any folder to add or remove this recipe. Recipes can belong to
            multiple folders at once.
          </p>

          <div
            className="flex flex-wrap gap-2"
            role="group"
            aria-label="Toggle folders for recipe"
          >
            {folders.map((folder) => {
              const selected = (recipe.folderIds ?? []).includes(folder.id);
              return (
                <button
                  key={folder.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={savingFolders}
                  onClick={() => void toggleRecipeFolder(folder.id)}
                  className={`inline-flex items-center gap-1.5 min-h-[42px] px-3.5 rounded-full text-sm font-medium border transition-colors cursor-pointer select-none ${
                    selected
                      ? 'cp-accent-bg border-transparent'
                      : 'cp-surface cp-border cp-ink hover:bg-[var(--cp-surface-muted)]'
                  }`}
                >
                  {selected ? (
                    <Check className="w-4 h-4" />
                  ) : (
                    <Folder className="w-4 h-4 opacity-60" />
                  )}
                  {folder.name}
                </button>
              );
            })}
          </div>

          <form
            onSubmit={handleCreateAndAssignFolder}
            className="flex gap-2 pt-2 border-t cp-border"
          >
            <input
              type="text"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="Create & assign new folder…"
              aria-label="New folder name"
              maxLength={80}
              className="flex-1 min-h-[44px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-sm"
            />
            <Button
              type="submit"
              size="sm"
              disabled={savingFolders || !newFolderName.trim()}
            >
              <FolderPlus className="w-4 h-4" />
              Add
            </Button>
          </form>
        </div>
      </Modal>
    </div>
  );
}
