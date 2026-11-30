'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  BookOpen,
  Check,
  Clock,
  Folder,
  FolderPlus,
  Heart,
  Link2,
  PackageCheck,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import {
  Button,
  Chip,
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  Modal,
} from '@/components/ui';
import { FolderPickerModal } from '@/components/FolderPickerModal';
import { isRecipeNew } from '@/domain/folders';
import { computeRecipePantryMatch } from '@/domain/pantryMatch';
import type {
  FolderRecord,
  PantryItemRecord,
  RecipeRecord,
} from '@/domain/types';
import { useHouseholdSync } from '@/hooks/useHouseholdSync';
import { readOfflineCache, writeOfflineCache } from '@/hooks/useOfflineCache';

export default function RecipeLibraryPage() {
  const router = useRouter();
  const [recipes, setRecipes] = useState<RecipeRecord[]>([]);
  const [pantryItems, setPantryItems] = useState<PantryItemRecord[]>([]);
  const [folders, setFolders] = useState<FolderRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [selectedFolder, setSelectedFolder] = useState<string>('all');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [pantrySort, setPantrySort] = useState(false);

  // Quick folder assignment modal for any saved recipe card
  const [pickerRecipeId, setPickerRecipeId] = useState<string | null>(null);

  // Manage Folders modal state
  const [manageOpen, setManageOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editingFolderName, setEditingFolderName] = useState('');
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderModalError, setFolderModalError] = useState<string | null>(null);

  const fetchLibrary = useCallback(async () => {
    const [recRes, panRes, folRes] = await Promise.all([
      fetch('/api/recipes', { cache: 'no-store' }),
      fetch('/api/pantry', { cache: 'no-store' }),
      fetch('/api/folders', { cache: 'no-store' }),
    ]);

    if (recRes.status === 401 || panRes.status === 401 || folRes.status === 401) {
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
    const folData = folRes.ok
      ? ((await folRes.json()) as { folders: FolderRecord[] })
      : { folders: [] };

    writeOfflineCache('recipes', recData.recipes);
    writeOfflineCache('pantry', panData.items);
    writeOfflineCache('folders', folData.folders);

    return {
      recipes: recData.recipes,
      pantry: panData.items,
      folders: folData.folders,
    };
  }, [router]);

  const reload = useCallback(async () => {
    setError(null);
    try {
      const result = await fetchLibrary();
      if (result) {
        setRecipes(result.recipes);
        setPantryItems(result.pantry);
        setFolders(result.folders);
      }
    } catch (err) {
      const cachedRecipes = readOfflineCache<RecipeRecord[]>('recipes');
      const cachedPantry = readOfflineCache<PantryItemRecord[]>('pantry');
      const cachedFolders = readOfflineCache<FolderRecord[]>('folders');
      if (cachedRecipes) {
        setRecipes(cachedRecipes);
        setPantryItems(cachedPantry || []);
        setFolders(cachedFolders || []);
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
        setFolders(result.folders);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        const cachedRecipes = readOfflineCache<RecipeRecord[]>('recipes');
        const cachedPantry = readOfflineCache<PantryItemRecord[]>('pantry');
        const cachedFolders = readOfflineCache<FolderRecord[]>('folders');
        if (cachedRecipes) {
          setRecipes(cachedRecipes);
          setPantryItems(cachedPantry || []);
          setFolders(cachedFolders || []);
        } else {
          setError(err instanceof Error ? err.message : 'Unable to load recipes');
        }
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchLibrary]);

  useHouseholdSync(['recipes', 'pantry', 'folders'], () => {
    void reload();
  });

  const folderById = useMemo(() => {
    const map = new Map<string, FolderRecord>();
    for (const f of folders) {
      map.set(f.id, f);
    }
    return map;
  }, [folders]);

  const newRecipesCount = useMemo(
    () => recipes.filter((r) => isRecipeNew(r.createdAt)).length,
    [recipes],
  );

  const folderCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of recipes) {
      for (const fid of r.folderIds ?? []) {
        counts.set(fid, (counts.get(fid) || 0) + 1);
      }
    }
    return counts;
  }, [recipes]);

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
        if (selectedFolder === 'new' && !isRecipeNew(recipe.createdAt)) {
          return false;
        }
        if (
          selectedFolder !== 'all' &&
          selectedFolder !== 'new' &&
          !(recipe.folderIds ?? []).includes(selectedFolder)
        ) {
          return false;
        }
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
  }, [
    recipes,
    inStockSet,
    selectedFolder,
    favoritesOnly,
    selectedTag,
    query,
    pantrySort,
  ]);

  async function handleCreateCustomFolder(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    setFolderBusy(true);
    setFolderModalError(null);
    try {
      const res = await fetch('/api/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = (await res.json()) as { folder?: FolderRecord; error?: string };
      if (!res.ok || !data.folder) {
        setFolderModalError(data.error || 'Could not create folder.');
        return;
      }
      setFolders((prev) => [...prev, data.folder!]);
      setNewFolderName('');
    } catch {
      setFolderModalError('Network error while creating folder.');
    } finally {
      setFolderBusy(false);
    }
  }

  async function handleRenameCustomFolder(folderId: string) {
    const trimmed = editingFolderName.trim();
    if (!trimmed) return;
    setFolderBusy(true);
    setFolderModalError(null);
    try {
      const res = await fetch(`/api/folders/${folderId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = (await res.json()) as { folder?: FolderRecord; error?: string };
      if (!res.ok || !data.folder) {
        setFolderModalError(data.error || 'Could not rename folder.');
        return;
      }
      setFolders((prev) =>
        prev.map((f) => (f.id === folderId ? data.folder! : f)),
      );
      setEditingFolderId(null);
      setEditingFolderName('');
    } catch {
      setFolderModalError('Network error while renaming folder.');
    } finally {
      setFolderBusy(false);
    }
  }

  async function handleDeleteCustomFolder(folder: FolderRecord) {
    if (
      !window.confirm(
        `Delete folder "${folder.name}"? Recipes inside it will stay in your cookbook.`,
      )
    ) {
      return;
    }
    setFolderBusy(true);
    setFolderModalError(null);
    try {
      const res = await fetch(`/api/folders/${folder.id}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setFolderModalError(data.error || 'Could not delete folder.');
        return;
      }
      setFolders((prev) => prev.filter((f) => f.id !== folder.id));
      if (selectedFolder === folder.id) {
        setSelectedFolder('all');
      }
      setRecipes((prev) =>
        prev.map((r) => ({
          ...r,
          folderIds: (r.folderIds ?? []).filter((id) => id !== folder.id),
        })),
      );
    } catch {
      setFolderModalError('Network error while deleting folder.');
    } finally {
      setFolderBusy(false);
    }
  }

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

        {/* Folders Row */}
        <div
          className="flex items-center gap-2 overflow-x-auto pb-1"
          role="group"
          aria-label="Filter by folder"
        >
          <Chip
            active={selectedFolder === 'all'}
            aria-pressed={selectedFolder === 'all'}
            onClick={() => setSelectedFolder('all')}
            className="shrink-0"
          >
            <Folder className="w-4 h-4" />
            All
            <span className="text-xs opacity-75">{recipes.length}</span>
          </Chip>

          <Chip
            active={selectedFolder === 'new'}
            aria-pressed={selectedFolder === 'new'}
            onClick={() =>
              setSelectedFolder((prev) => (prev === 'new' ? 'all' : 'new'))
            }
            className="shrink-0"
          >
            <Sparkles className="w-4 h-4" />
            New
            <span className="text-xs opacity-75">{newRecipesCount}</span>
          </Chip>

          {folders.map((folder) => {
            const count = folderCounts.get(folder.id) ?? 0;
            const active = selectedFolder === folder.id;
            return (
              <Chip
                key={folder.id}
                active={active}
                aria-pressed={active}
                onClick={() =>
                  setSelectedFolder((prev) =>
                    prev === folder.id ? 'all' : folder.id,
                  )
                }
                className="shrink-0"
              >
                {folder.name}
                <span className="text-xs opacity-75">{count}</span>
              </Chip>
            );
          })}

          <button
            type="button"
            onClick={() => {
              setFolderModalError(null);
              setManageOpen(true);
            }}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-full text-sm font-semibold border border-dashed cp-border cp-accent-text hover:bg-[var(--cp-surface-muted)] transition-colors cursor-pointer shrink-0"
          >
            <FolderPlus className="w-4 h-4" />
            Manage Folders
          </button>
        </div>

        {/* Quick Filter & Tag Chips */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <Chip
            active={favoritesOnly}
            aria-pressed={favoritesOnly}
            onClick={() => setFavoritesOnly((v) => !v)}
            className="shrink-0"
          >
            <Heart className="w-4 h-4" />
            Favorites
          </Chip>
          <Chip
            active={pantrySort}
            aria-pressed={pantrySort}
            onClick={() => setPantrySort((v) => !v)}
            className="shrink-0"
          >
            <PackageCheck className="w-4 h-4" />
            Can Make Now
          </Chip>
          {allTags.map((tag) => (
            <Chip
              key={tag}
              active={selectedTag === tag}
              aria-pressed={selectedTag === tag}
              onClick={() =>
                setSelectedTag((prev) => (prev === tag ? null : tag))
              }
              className="shrink-0"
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
            description="No recipes match this folder or filter combination yet."
            action={
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setSelectedFolder('all');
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
            const recipeFolderNames = (recipe.folderIds ?? [])
              .map((fid) => folderById.get(fid)?.name)
              .filter((name): name is string => Boolean(name));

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

                  <button
                    type="button"
                    aria-label={`Assign folders for ${recipe.title}`}
                    title="Assign folders"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setPickerRecipeId(recipe.id);
                    }}
                    className="absolute top-2.5 left-2.5 w-9 h-9 rounded-full bg-black/55 hover:bg-black/75 text-white flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <Folder className="w-4 h-4" />
                  </button>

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

                  {recipeFolderNames.length > 0 || recipe.tags.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {recipeFolderNames.slice(0, 2).map((name) => (
                        <span
                          key={`folder-${name}`}
                          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold cp-accent-soft"
                        >
                          <Folder className="w-3 h-3" />
                          {name}
                        </span>
                      ))}
                      {recipe.tags.slice(0, 2).map((tag) => (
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

      {/* Manage Folders Modal */}
      <Modal
        open={manageOpen}
        title="Manage Folders"
        onClose={() => {
          setManageOpen(false);
          setEditingFolderId(null);
          setFolderModalError(null);
        }}
      >
        <div className="space-y-4">
          {folderModalError ? (
            <ErrorBanner
              message={folderModalError}
              onDismiss={() => setFolderModalError(null)}
            />
          ) : null}

          <form onSubmit={handleCreateCustomFolder} className="flex gap-2">
            <input
              type="text"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="New folder name (e.g. Weeknight, Holiday)…"
              aria-label="New folder name"
              maxLength={80}
              className="flex-1 min-h-[44px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-sm"
            />
            <Button
              type="submit"
              size="sm"
              disabled={folderBusy || !newFolderName.trim()}
            >
              <Plus className="w-4 h-4" />
              Add
            </Button>
          </form>

          <div className="divide-y cp-border border cp-border rounded-2xl overflow-hidden">
            {folders.map((folder) => {
              const count = folderCounts.get(folder.id) ?? 0;
              const isEditing = editingFolderId === folder.id;
              return (
                <div
                  key={folder.id}
                  className="flex items-center justify-between gap-2 px-3.5 py-2.5 cp-surface"
                >
                  {isEditing ? (
                    <div className="flex-1 flex items-center gap-2">
                      <input
                        type="text"
                        value={editingFolderName}
                        onChange={(e) => setEditingFolderName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleRenameCustomFolder(folder.id);
                          } else if (e.key === 'Escape') {
                            setEditingFolderId(null);
                          }
                        }}
                        aria-label="Rename folder"
                        maxLength={80}
                        className="flex-1 min-h-[38px] px-2.5 rounded-lg border cp-border cp-surface-muted cp-ink text-sm"
                      />
                      <button
                        type="button"
                        aria-label="Save folder name"
                        disabled={folderBusy || !editingFolderName.trim()}
                        onClick={() => void handleRenameCustomFolder(folder.id)}
                        className="w-9 h-9 rounded-lg cp-accent-bg flex items-center justify-center cursor-pointer disabled:opacity-50"
                      >
                        <Check className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        aria-label="Cancel rename"
                        onClick={() => setEditingFolderId(null)}
                        className="w-9 h-9 rounded-lg cp-surface-muted cp-ink-muted flex items-center justify-center cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center gap-2 min-w-0">
                        <Folder className="w-4 h-4 cp-accent-text shrink-0" />
                        <span className="font-semibold text-sm cp-ink truncate">
                          {folder.name}
                        </span>
                        <span className="text-xs cp-ink-muted shrink-0">
                          ({count})
                        </span>
                      </div>

                      {folder.isSystem ? (
                        <span className="px-2 py-0.5 rounded-full text-xs font-medium cp-surface-muted cp-ink-muted shrink-0">
                          System
                        </span>
                      ) : (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            aria-label={`Rename ${folder.name}`}
                            disabled={folderBusy}
                            onClick={() => {
                              setEditingFolderId(folder.id);
                              setEditingFolderName(folder.name);
                              setFolderModalError(null);
                            }}
                            className="w-9 h-9 rounded-lg hover:bg-[var(--cp-surface-muted)] cp-ink-muted flex items-center justify-center cursor-pointer"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete ${folder.name}`}
                            disabled={folderBusy}
                            onClick={() => void handleDeleteCustomFolder(folder)}
                            className="w-9 h-9 rounded-lg hover:bg-[var(--cp-surface-muted)] text-[#C62828] dark:text-[#ef5350] flex items-center justify-center cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>

          <p className="text-xs cp-ink-muted">
            Deleting a custom folder only removes the folder label — your saved
            recipes are never deleted.
          </p>
        </div>
      </Modal>

      {/* Quick Folder Assignment Modal */}
      {(() => {
        const pickerRecipe = pickerRecipeId
          ? recipes.find((r) => r.id === pickerRecipeId) ?? null
          : null;
        return (
          <FolderPickerModal
            open={Boolean(pickerRecipe)}
            recipeId={pickerRecipe?.id ?? null}
            recipeTitle={pickerRecipe?.title}
            folders={folders}
            selectedFolderIds={pickerRecipe?.folderIds ?? []}
            onClose={() => setPickerRecipeId(null)}
            onChangeFolderIds={(rid, nextIds) => {
              setRecipes((prev) =>
                prev.map((r) =>
                  r.id === rid ? { ...r, folderIds: nextIds } : r,
                ),
              );
            }}
            onFolderCreated={(created) => {
              setFolders((prev) => [...prev, created]);
            }}
          />
        );
      })()}
    </div>
  );
}
