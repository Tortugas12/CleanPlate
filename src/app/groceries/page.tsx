'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Check,
  ChevronDown,
  ChevronRight,
  PackageCheck,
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
} from '@/components/ui';
import { formatQuantity } from '@/domain/scaling';
import { AISLE_CATEGORIES, type GroceryItemRecord } from '@/domain/types';
import { useHouseholdSync } from '@/hooks/useHouseholdSync';
import { readOfflineCache, writeOfflineCache } from '@/hooks/useOfflineCache';

export default function GroceriesPage() {
  const router = useRouter();
  const [items, setItems] = useState<GroceryItemRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [newName, setNewName] = useState('');
  const [newAisle, setNewAisle] = useState<string>('Produce');
  const [adding, setAdding] = useState(false);
  const [showChecked, setShowChecked] = useState(true);

  const fetchGroceries = useCallback(async () => {
    const res = await fetch('/api/groceries', { cache: 'no-store' });
    if (res.status === 401) {
      router.push('/login');
      return null;
    }
    if (!res.ok) throw new Error('Could not load grocery list');
    const data = (await res.json()) as { items: GroceryItemRecord[] };
    writeOfflineCache('groceries', data.items);
    return data.items;
  }, [router]);

  const reload = useCallback(async () => {
    setError(null);
    try {
      const list = await fetchGroceries();
      if (list) setItems(list);
    } catch (err) {
      const cached = readOfflineCache<GroceryItemRecord[]>('groceries');
      if (cached) setItems(cached);
      else
        setError(err instanceof Error ? err.message : 'Unable to load groceries');
    } finally {
      setLoading(false);
    }
  }, [fetchGroceries]);

  useEffect(() => {
    let active = true;
    fetchGroceries()
      .then((list) => {
        if (!active || !list) return;
        setItems(list);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        const cached = readOfflineCache<GroceryItemRecord[]>('groceries');
        if (cached) setItems(cached);
        else
          setError(
            err instanceof Error ? err.message : 'Unable to load groceries',
          );
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchGroceries]);

  useHouseholdSync(['groceries'], () => {
    void reload();
  });

  async function handleQuickAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    setAdding(true);
    setError(null);
    try {
      const res = await fetch('/api/groceries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName.trim(), aisle: newAisle }),
      });
      if (!res.ok) throw new Error('Failed to add item');
      const data = (await res.json()) as { items: GroceryItemRecord[] };
      setItems(data.items);
      writeOfflineCache('groceries', data.items);
      setNewName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add item');
    } finally {
      setAdding(false);
    }
  }

  async function toggleChecked(item: GroceryItemRecord) {
    const nextVal = !item.isChecked;
    setItems((prev) =>
      prev.map((i) => (i.id === item.id ? { ...i, isChecked: nextVal } : i)),
    );
    try {
      await fetch(`/api/groceries/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isChecked: nextVal }),
      });
    } catch {
      void reload();
    }
  }

  async function removeItem(id: string) {
    setItems((prev) => prev.filter((i) => i.id !== id));
    try {
      await fetch(`/api/groceries/${id}`, { method: 'DELETE' });
    } catch {
      void reload();
    }
  }

  async function clearChecked() {
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/groceries', { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to clear checked items');
      setItems((prev) => prev.filter((i) => !i.isChecked));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear checked');
    }
  }

  async function moveCheckedToPantry() {
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/groceries/move-to-pantry', {
        method: 'POST',
      });
      const data = (await res.json()) as { movedCount?: number; error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to move to Pantry');
      setItems((prev) => prev.filter((i) => !i.isChecked));
      setNotice(
        `Moved ${data.movedCount || 0} checked items into your At Home Pantry.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not move items');
    }
  }

  const uncheckedItems = useMemo(
    () => items.filter((i) => !i.isChecked),
    [items],
  );
  const checkedItems = useMemo(() => items.filter((i) => i.isChecked), [items]);

  const groupedByAisle = useMemo(() => {
    const map = new Map<string, GroceryItemRecord[]>();
    for (const item of uncheckedItems) {
      const list = map.get(item.aisle) || [];
      list.push(item);
      map.set(item.aisle, list);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [uncheckedItems]);

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold cp-ink">
            Grocery List
          </h1>
          <p className="text-sm sm:text-base cp-ink-muted">
            {uncheckedItems.length} left to pick up · Synced live across your
            household.
          </p>
        </div>

        {checkedItems.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="pantry" size="sm" onClick={moveCheckedToPantry}>
              <PackageCheck className="w-4 h-4" />
              Move Checked to Pantry ({checkedItems.length})
            </Button>
            <Button variant="secondary" size="sm" onClick={clearChecked}>
              <Trash2 className="w-4 h-4" />
              Clear Checked
            </Button>
          </div>
        ) : null}
      </div>

      {/* Quick Add Bar */}
      <Card>
        <form
          onSubmit={handleQuickAdd}
          className="flex flex-col sm:flex-row gap-2.5"
        >
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Quick add grocery item (e.g., Avocados, Sourdough)"
            aria-label="New grocery item"
            className="flex-1 min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
          />
          <select
            aria-label="Aisle"
            value={newAisle}
            onChange={(e) => setNewAisle(e.target.value)}
            className="min-h-[48px] px-3 rounded-xl border cp-border cp-surface cp-ink text-sm font-medium"
          >
            {AISLE_CATEGORIES.map((aisle) => (
              <option key={aisle} value={aisle}>
                {aisle}
              </option>
            ))}
          </select>
          <Button type="submit" disabled={adding || !newName.trim()}>
            <Plus className="w-4 h-4" />
            Add
          </Button>
        </form>
      </Card>

      {notice ? (
        <div className="p-3.5 rounded-2xl cp-pantry-badge font-semibold text-sm sm:text-base">
          {notice}
        </div>
      ) : null}

      {error ? <ErrorBanner message={error} onRetry={reload} /> : null}

      {loading ? (
        <LoadingSkeleton rows={3} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<ShoppingCart className="w-7 h-7" />}
          title="Your grocery list is clear"
          description="Add items manually above, tap 'Add Missing to Groceries' on any recipe, or send your Weekly Meal Plan here."
        />
      ) : (
        <div className="space-y-4">
          {groupedByAisle.map(([aisle, aisleItems]) => (
            <Card key={aisle} className="space-y-2">
              <h2 className="text-sm font-bold uppercase tracking-wider cp-ink-muted">
                {aisle} ({aisleItems.length})
              </h2>
              <ul className="divide-y cp-border">
                {aisleItems.map((item) => {
                  const qtyStr = formatQuantity(item.quantity);
                  const measure = [qtyStr, item.unit].filter(Boolean).join(' ');
                  return (
                    <li
                      key={item.id}
                      className="py-1.5 flex items-center justify-between gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => void toggleChecked(item)}
                        className="flex-1 min-h-[48px] flex items-center gap-3.5 text-left cursor-pointer"
                      >
                        <span className="w-6 h-6 rounded-lg border-2 cp-border cp-surface shrink-0" />
                        <span className="text-base sm:text-lg cp-ink">
                          {measure ? (
                            <strong className="mr-1.5">{measure}</strong>
                          ) : null}
                          {item.name}
                        </span>
                      </button>

                      <button
                        type="button"
                        aria-label={`Delete ${item.name}`}
                        onClick={() => void removeItem(item.id)}
                        className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:bg-[var(--cp-surface-muted)] cp-ink-muted cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </Card>
          ))}

          {/* Collapsible Checked Off Section */}
          {checkedItems.length > 0 ? (
            <Card className="space-y-2">
              <button
                type="button"
                onClick={() => setShowChecked((v) => !v)}
                className="w-full flex items-center justify-between min-h-[40px] text-sm font-bold uppercase tracking-wider cp-ink-muted cursor-pointer"
              >
                <span className="flex items-center gap-1.5">
                  {showChecked ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  Checked Off ({checkedItems.length})
                </span>
              </button>

              {showChecked ? (
                <ul className="divide-y cp-border">
                  {checkedItems.map((item) => (
                    <li
                      key={item.id}
                      className="py-1.5 flex items-center justify-between gap-2 opacity-60"
                    >
                      <button
                        type="button"
                        onClick={() => void toggleChecked(item)}
                        className="flex-1 min-h-[44px] flex items-center gap-3 text-left cursor-pointer"
                      >
                        <span className="w-6 h-6 rounded-lg bg-[#2E7D5B] text-white flex items-center justify-center shrink-0">
                          <Check className="w-4 h-4 stroke-[3]" />
                        </span>
                        <span className="text-base line-through cp-ink">
                          {item.name}
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${item.name}`}
                        onClick={() => void removeItem(item.id)}
                        className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:bg-[var(--cp-surface-muted)] cp-ink-muted cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </Card>
          ) : null}
        </div>
      )}
    </div>
  );
}
