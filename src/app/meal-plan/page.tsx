'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Plus,
  ShoppingCart,
  Trash2,
} from 'lucide-react';
import {
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  Modal,
} from '@/components/ui';
import {
  MEAL_TYPES,
  type MealPlanEntryRecord,
  type MealType,
  type RecipeRecord,
} from '@/domain/types';
import { useHouseholdSync } from '@/hooks/useHouseholdSync';
import { readOfflineCache, writeOfflineCache } from '@/hooks/useOfflineCache';

function getMondayOfWeek(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay(); // 0=Sun, 1=Mon
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

function formatIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDays(d: Date, days: number): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  copy.setDate(copy.getDate() + days);
  return copy;
}

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export default function MealPlanPage() {
  const router = useRouter();
  const [weekStart, setWeekStart] = useState<Date>(() =>
    getMondayOfWeek(new Date()),
  );
  const [entries, setEntries] = useState<MealPlanEntryRecord[]>([]);
  const [recipes, setRecipes] = useState<RecipeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [skipInPantry, setSkipInPantry] = useState(true);
  const [sendingGroceries, setSendingGroceries] = useState(false);
  const [groceryMessage, setGroceryMessage] = useState<string | null>(null);

  // Recipe picker modal state
  const [pickerSlot, setPickerSlot] = useState<{
    planDate: string;
    mealType: MealType;
  } | null>(null);
  const [pickerSearch, setPickerSearch] = useState('');

  const weekDays = useMemo(() => {
    return Array.from({ length: 7 }, (_, i) => {
      const date = addDays(weekStart, i);
      return {
        iso: formatIsoDate(date),
        dayName: DAY_NAMES[i] || '',
        label: `${MONTH_NAMES[date.getMonth()]} ${date.getDate()}`,
      };
    });
  }, [weekStart]);

  const startIso = weekDays[0]!.iso;
  const endIso = weekDays[6]!.iso;
  const cacheKey = `mealplan:${startIso}`;

  const fetchWeek = useCallback(async () => {
    const [planRes, recRes] = await Promise.all([
      fetch(`/api/meal-plan?start=${startIso}&end=${endIso}`, {
        cache: 'no-store',
      }),
      fetch('/api/recipes', { cache: 'no-store' }),
    ]);

    if (planRes.status === 401 || recRes.status === 401) {
      router.push('/login');
      return null;
    }
    if (!planRes.ok) throw new Error('Could not load meal plan');

    const planData = (await planRes.json()) as {
      entries: MealPlanEntryRecord[];
    };
    const recData = recRes.ok
      ? ((await recRes.json()) as { recipes: RecipeRecord[] })
      : { recipes: [] };

    writeOfflineCache(cacheKey, planData.entries);
    writeOfflineCache('recipes', recData.recipes);

    return { entries: planData.entries, recipes: recData.recipes };
  }, [startIso, endIso, cacheKey, router]);

  const reload = useCallback(async () => {
    setError(null);
    try {
      const res = await fetchWeek();
      if (res) {
        setEntries(res.entries);
        setRecipes(res.recipes);
      }
    } catch (err) {
      const cached = readOfflineCache<MealPlanEntryRecord[]>(cacheKey);
      const cachedRec = readOfflineCache<RecipeRecord[]>('recipes');
      if (cached) {
        setEntries(cached);
        setRecipes(cachedRec || []);
      } else {
        setError(
          err instanceof Error ? err.message : 'Unable to load meal plan',
        );
      }
    } finally {
      setLoading(false);
    }
  }, [fetchWeek, cacheKey]);

  useEffect(() => {
    let active = true;
    fetchWeek()
      .then((res) => {
        if (!active || !res) return;
        setEntries(res.entries);
        setRecipes(res.recipes);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        const cached = readOfflineCache<MealPlanEntryRecord[]>(cacheKey);
        const cachedRec = readOfflineCache<RecipeRecord[]>('recipes');
        if (cached) {
          setEntries(cached);
          setRecipes(cachedRec || []);
        } else {
          setError(
            err instanceof Error ? err.message : 'Unable to load meal plan',
          );
        }
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchWeek, cacheKey]);

  useHouseholdSync(['meal-plan', 'recipes'], () => {
    void reload();
  });

  async function assignRecipe(recipeId: string) {
    if (!pickerSlot) return;
    setError(null);
    try {
      const res = await fetch('/api/meal-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planDate: pickerSlot.planDate,
          mealType: pickerSlot.mealType,
          recipeId,
        }),
      });
      if (!res.ok) throw new Error('Could not add meal');
      setPickerSlot(null);
      setPickerSearch('');
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to schedule meal');
    }
  }

  async function removeEntry(entryId: string) {
    setEntries((prev) => prev.filter((e) => e.id !== entryId));
    try {
      await fetch(`/api/meal-plan?id=${encodeURIComponent(entryId)}`, {
        method: 'DELETE',
      });
    } catch {
      void reload();
    }
  }

  async function sendWeekToGroceries() {
    setSendingGroceries(true);
    setGroceryMessage(null);
    setError(null);
    try {
      const res = await fetch('/api/meal-plan/to-groceries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          start: startIso,
          end: endIso,
          skipInPantry,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to generate groceries');
      setGroceryMessage(data.message || 'Sent week to Grocery List!');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not generate grocery list',
      );
    } finally {
      setSendingGroceries(false);
    }
  }

  const filteredPickerRecipes = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    if (!q) return recipes;
    return recipes.filter((r) => r.title.toLowerCase().includes(q));
  }, [recipes, pickerSearch]);

  return (
    <div className="space-y-6">
      {/* Header + Week Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold cp-ink">
            Weekly Meal Plan
          </h1>
          <p className="text-sm sm:text-base cp-ink-muted">
            {weekDays[0]?.label} – {weekDays[6]?.label}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-xl border cp-border cp-surface overflow-hidden">
            <button
              type="button"
              aria-label="Previous week"
              onClick={() => setWeekStart((d) => addDays(d, -7))}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center hover:bg-[var(--cp-surface-muted)] cp-ink cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => setWeekStart(getMondayOfWeek(new Date()))}
              className="min-h-[44px] px-3.5 text-sm font-bold cp-ink hover:bg-[var(--cp-surface-muted)] cursor-pointer border-x cp-border"
            >
              This Week
            </button>
            <button
              type="button"
              aria-label="Next week"
              onClick={() => setWeekStart((d) => addDays(d, 7))}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center hover:bg-[var(--cp-surface-muted)] cp-ink cursor-pointer"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </div>
        </div>
      </div>

      {/* Send to Grocery List Bar */}
      <Card className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <label className="flex items-center gap-3 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={skipInPantry}
            onChange={(e) => setSkipInPantry(e.target.checked)}
            className="w-5 h-5 accent-[#2E7D5B] rounded cursor-pointer"
          />
          <span className="text-sm sm:text-base font-semibold cp-ink">
            Skip items already in Pantry
          </span>
        </label>

        <Button
          onClick={sendWeekToGroceries}
          disabled={sendingGroceries || entries.length === 0}
        >
          <ShoppingCart className="w-4 h-4" />
          {sendingGroceries ? 'Generating…' : 'Send Week to Grocery List'}
        </Button>
      </Card>

      {groceryMessage ? (
        <div className="p-4 rounded-2xl cp-pantry-badge flex flex-wrap items-center justify-between gap-3 font-semibold">
          <span>{groceryMessage}</span>
          <Link href="/groceries" className="underline font-bold">
            Open Groceries →
          </Link>
        </div>
      ) : null}

      {error ? <ErrorBanner message={error} onRetry={reload} /> : null}

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-7 gap-3">
          {weekDays.map((day) => {
            const dayEntries = entries.filter((e) => e.planDate === day.iso);
            const isToday = day.iso === formatIsoDate(new Date());

            return (
              <Card
                key={day.iso}
                padded={false}
                className={`flex flex-col overflow-hidden ${
                  isToday ? 'ring-2 ring-[#D95D39]' : ''
                }`}
              >
                <div
                  className={`px-3.5 py-2.5 border-b cp-border flex items-center justify-between ${
                    isToday ? 'cp-accent-soft' : 'cp-surface-muted'
                  }`}
                >
                  <span className="font-extrabold text-sm">{day.dayName}</span>
                  <span className="text-xs font-semibold opacity-80">
                    {day.label}
                  </span>
                </div>

                <div className="p-3 space-y-3 flex-1">
                  {MEAL_TYPES.map((mealType) => {
                    const slotEntries = dayEntries.filter(
                      (e) => e.mealType === mealType,
                    );
                    return (
                      <div key={mealType} className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold uppercase tracking-wider cp-ink-muted">
                            {mealType}
                          </span>
                          <button
                            type="button"
                            aria-label={`Add ${mealType} for ${day.dayName}`}
                            onClick={() =>
                              setPickerSlot({ planDate: day.iso, mealType })
                            }
                            className="w-7 h-7 rounded-lg hover:bg-[var(--cp-surface-muted)] flex items-center justify-center cp-accent-text cursor-pointer"
                          >
                            <Plus className="w-4 h-4" />
                          </button>
                        </div>

                        {slotEntries.length === 0 ? (
                          <button
                            type="button"
                            onClick={() =>
                              setPickerSlot({ planDate: day.iso, mealType })
                            }
                            className="w-full py-2 px-2.5 rounded-xl border border-dashed cp-border text-xs cp-ink-muted hover:cp-ink hover:bg-[var(--cp-surface-muted)] text-left cursor-pointer"
                          >
                            + Add meal
                          </button>
                        ) : (
                          <div className="space-y-1.5">
                            {slotEntries.map((entry) => (
                              <div
                                key={entry.id}
                                className="p-2 rounded-xl cp-surface-muted border cp-border flex items-start justify-between gap-1.5"
                              >
                                <Link
                                  href={`/recipes/${entry.recipeId}`}
                                  className="text-xs sm:text-sm font-semibold cp-ink hover:underline line-clamp-2 leading-snug"
                                >
                                  {entry.recipe?.title || 'Recipe'}
                                </Link>
                                <button
                                  type="button"
                                  aria-label="Remove planned meal"
                                  onClick={() => void removeEntry(entry.id)}
                                  className="p-1 rounded-md hover:bg-black/10 cp-ink-muted shrink-0 cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Recipe Picker Modal */}
      <Modal
        open={pickerSlot !== null}
        title={
          pickerSlot
            ? `Pick ${pickerSlot.mealType} (${pickerSlot.planDate})`
            : 'Pick a Recipe'
        }
        onClose={() => {
          setPickerSlot(null);
          setPickerSearch('');
        }}
      >
        <div className="space-y-4">
          <input
            type="search"
            value={pickerSearch}
            onChange={(e) => setPickerSearch(e.target.value)}
            placeholder="Search your cookbook…"
            className="w-full min-h-[46px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
          />

          {filteredPickerRecipes.length === 0 ? (
            <EmptyState
              icon={<CalendarDays className="w-6 h-6" />}
              title="No recipes found"
              description="Import or add a recipe first to schedule it on your weekly meal plan."
              action={
                <Link
                  href="/import"
                  className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl font-semibold cp-accent-bg"
                >
                  Import a Recipe
                </Link>
              }
            />
          ) : (
            <ul className="divide-y cp-border max-h-80 overflow-y-auto">
              {filteredPickerRecipes.map((rec) => (
                <li key={rec.id}>
                  <button
                    type="button"
                    onClick={() => void assignRecipe(rec.id)}
                    className="w-full py-3 px-2 flex items-center justify-between gap-3 text-left hover:bg-[var(--cp-surface-muted)] rounded-xl cursor-pointer"
                  >
                    <span className="font-semibold cp-ink">{rec.title}</span>
                    <span className="text-xs cp-ink-muted shrink-0">
                      {rec.servings} serv
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Modal>
    </div>
  );
}
