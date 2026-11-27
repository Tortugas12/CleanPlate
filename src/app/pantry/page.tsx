'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, PackageCheck, Plus, Sparkles, Trash2 } from 'lucide-react';
import {
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
} from '@/components/ui';
import { AISLE_CATEGORIES, type PantryItemRecord } from '@/domain/types';
import { useHouseholdSync } from '@/hooks/useHouseholdSync';
import { readOfflineCache, writeOfflineCache } from '@/hooks/useOfflineCache';

const STARTER_STAPLES = [
  { name: 'Salt', category: 'Spices' },
  { name: 'Black Pepper', category: 'Spices' },
  { name: 'Olive Oil', category: 'Pantry & Dry Goods' },
  { name: 'Butter', category: 'Dairy & Eggs' },
  { name: 'Garlic', category: 'Produce' },
  { name: 'All-Purpose Flour', category: 'Pantry & Dry Goods' },
  { name: 'Sugar', category: 'Pantry & Dry Goods' },
  { name: 'Eggs', category: 'Dairy & Eggs' },
  { name: 'Milk', category: 'Dairy & Eggs' },
];

export default function PantryPage() {
  const router = useRouter();
  const [items, setItems] = useState<PantryItemRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState<string>('Pantry & Dry Goods');
  const [adding, setAdding] = useState(false);

  const fetchPantry = useCallback(async () => {
    const res = await fetch('/api/pantry', { cache: 'no-store' });
    if (res.status === 401) {
      router.push('/login');
      return null;
    }
    if (!res.ok) throw new Error('Could not load pantry');
    const data = (await res.json()) as { items: PantryItemRecord[] };
    writeOfflineCache('pantry', data.items);
    return data.items;
  }, [router]);

  const reload = useCallback(async () => {
    setError(null);
    try {
      const list = await fetchPantry();
      if (list) setItems(list);
    } catch (err) {
      const cached = readOfflineCache<PantryItemRecord[]>('pantry');
      if (cached) setItems(cached);
      else setError(err instanceof Error ? err.message : 'Unable to load pantry');
    } finally {
      setLoading(false);
    }
  }, [fetchPantry]);

  useEffect(() => {
    let active = true;
    fetchPantry()
      .then((list) => {
        if (!active || !list) return;
        setItems(list);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        const cached = readOfflineCache<PantryItemRecord[]>('pantry');
        if (cached) setItems(cached);
        else setError(err instanceof Error ? err.message : 'Unable to load pantry');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchPantry]);

  useHouseholdSync(['pantry'], () => {
    void reload();
  });

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    setAdding(true);
    setError(null);
    try {
      const res = await fetch('/api/pantry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName.trim(),
          category: newCategory,
          inStock: true,
        }),
      });
      if (!res.ok) throw new Error('Failed to add pantry item');
      const data = (await res.json()) as { items: PantryItemRecord[] };
      setItems(data.items);
      writeOfflineCache('pantry', data.items);
      setNewName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add item');
    } finally {
      setAdding(false);
    }
  }

  async function addStarterStaples() {
    setAdding(true);
    setError(null);
    try {
      const res = await fetch('/api/pantry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: STARTER_STAPLES.map((s) => ({ ...s, inStock: true })),
        }),
      });
      if (!res.ok) throw new Error('Failed to add starter staples');
      const data = (await res.json()) as { items: PantryItemRecord[] };
      setItems(data.items);
      writeOfflineCache('pantry', data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add staples');
    } finally {
      setAdding(false);
    }
  }

  async function toggleStock(item: PantryItemRecord) {
    const nextVal = !item.inStock;
    setItems((prev) =>
      prev.map((i) => (i.id === item.id ? { ...i, inStock: nextVal } : i)),
    );
    try {
      await fetch(`/api/pantry/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inStock: nextVal }),
      });
    } catch {
      void reload();
    }
  }

  async function removeItem(id: string) {
    setItems((prev) => prev.filter((i) => i.id !== id));
    try {
      await fetch(`/api/pantry/${id}`, { method: 'DELETE' });
    } catch {
      void reload();
    }
  }

  const grouped = useMemo(() => {
    const map = new Map<string, PantryItemRecord[]>();
    for (const item of items) {
      const list = map.get(item.category) || [];
      list.push(item);
      map.set(item.category, list);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [items]);

  const inStockCount = items.filter((i) => i.inStock).length;

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold cp-ink">
            At Home Pantry
          </h1>
          <p className="text-sm sm:text-base cp-ink-muted">
            {inStockCount} in stock · Cross-referenced automatically on every
            recipe and grocery list.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={adding}
          onClick={addStarterStaples}
        >
          <Sparkles className="w-4 h-4 cp-accent-text" />
          Add Starter Staples
        </Button>
      </div>

      {/* Quick Add Form */}
      <Card>
        <form
          onSubmit={handleAdd}
          className="flex flex-col sm:flex-row gap-2.5"
        >
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Add ingredient at home (e.g., Olive Oil, Garlic, Chicken)"
            aria-label="New pantry ingredient"
            className="flex-1 min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
          />
          <select
            aria-label="Category"
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value)}
            className="min-h-[48px] px-3 rounded-xl border cp-border cp-surface cp-ink text-sm font-medium"
          >
            {AISLE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <Button type="submit" disabled={adding || !newName.trim()}>
            <Plus className="w-4 h-4" />
            Add
          </Button>
        </form>
      </Card>

      {error ? <ErrorBanner message={error} onRetry={reload} /> : null}

      {loading ? (
        <LoadingSkeleton rows={3} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<PackageCheck className="w-7 h-7" />}
          title="Your pantry list is empty"
          description="Add everyday staples you keep at home so CleanPlate shows which recipes you can cook right now and skips them on your grocery list."
          action={
            <Button onClick={addStarterStaples} disabled={adding}>
              <Sparkles className="w-4 h-4" />
              Add 9 Everyday Staples
            </Button>
          }
        />
      ) : (
        <div className="space-y-4">
          {grouped.map(([category, list]) => (
            <Card key={category} className="space-y-2">
              <h2 className="text-sm font-bold uppercase tracking-wider cp-ink-muted">
                {category} ({list.filter((i) => i.inStock).length}/{list.length})
              </h2>
              <ul className="divide-y cp-border">
                {list.map((item) => (
                  <li
                    key={item.id}
                    className="py-2 flex items-center justify-between gap-3"
                  >
                    <button
                      type="button"
                      onClick={() => void toggleStock(item)}
                      className="flex-1 min-h-[44px] flex items-center gap-3 text-left cursor-pointer"
                    >
                      <span
                        className={`w-6 h-6 rounded-lg border-2 flex items-center justify-center shrink-0 transition-colors ${
                          item.inStock
                            ? 'bg-[#2E7D5B] border-[#2E7D5B] text-white'
                            : 'cp-border cp-surface'
                        }`}
                      >
                        {item.inStock ? (
                          <Check className="w-4 h-4 stroke-[3]" />
                        ) : null}
                      </span>
                      <span
                        className={`text-base font-medium ${
                          item.inStock ? 'cp-ink' : 'cp-ink-muted line-through'
                        }`}
                      >
                        {item.name}
                      </span>
                      <span
                        className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                          item.inStock
                            ? 'cp-pantry-badge'
                            : 'cp-surface-muted cp-ink-muted'
                        }`}
                      >
                        {item.inStock ? 'In Stock' : 'Out'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void removeItem(item.id)}
                      aria-label={`Remove ${item.name}`}
                      className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:bg-[var(--cp-surface-muted)] cp-ink-muted cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
