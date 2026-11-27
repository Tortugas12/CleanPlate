'use client';

import React, { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import {
  AISLE_CATEGORIES,
  type Ingredient,
  type RecipeInput,
  type RecipeStep,
  type SourceType,
} from '@/domain/types';
import { Button, Card, ErrorBanner } from '@/components/ui';

export interface RecipeFormInitialValues {
  title: string;
  sourceUrl: string;
  sourceType: SourceType;
  imagePath: string | null;
  remoteImageUrl: string | null;
  servings: number;
  prepMinutes: number | null;
  cookMinutes: number | null;
  ingredients: Ingredient[];
  steps: RecipeStep[];
  tags: string[];
  isFavorite: boolean;
  notes: string;
}

interface RecipeFormProps {
  initialValues?: Partial<RecipeFormInitialValues>;
  submitLabel?: string;
  onSubmit: (payload: RecipeInput) => Promise<void>;
  onCancel?: () => void;
}

function makeEmptyIngredient(): Ingredient {
  return {
    id: `ing-${Math.random().toString(36).slice(2, 9)}`,
    quantity: null,
    unit: null,
    name: '',
    notes: null,
    aisle: 'Other',
  };
}

function makeEmptyStep(order: number): RecipeStep {
  return {
    id: `step-${Math.random().toString(36).slice(2, 9)}`,
    order,
    text: '',
  };
}

export function RecipeForm({
  initialValues,
  submitLabel = 'Save Recipe',
  onSubmit,
  onCancel,
}: RecipeFormProps) {
  const [title, setTitle] = useState(initialValues?.title || '');
  const [sourceUrl, setSourceUrl] = useState(initialValues?.sourceUrl || '');
  const [sourceType] = useState<SourceType>(initialValues?.sourceType || 'manual');
  const [imagePath] = useState<string | null>(initialValues?.imagePath ?? null);
  const [remoteImageUrl] = useState<string | null>(
    initialValues?.remoteImageUrl ?? null,
  );
  const [servings, setServings] = useState(String(initialValues?.servings ?? 4));
  const [prepMinutes, setPrepMinutes] = useState(
    initialValues?.prepMinutes !== null && initialValues?.prepMinutes !== undefined
      ? String(initialValues.prepMinutes)
      : '',
  );
  const [cookMinutes, setCookMinutes] = useState(
    initialValues?.cookMinutes !== null && initialValues?.cookMinutes !== undefined
      ? String(initialValues.cookMinutes)
      : '',
  );
  const [tagsText, setTagsText] = useState((initialValues?.tags || []).join(', '));
  const [notes, setNotes] = useState(initialValues?.notes || '');
  const [ingredients, setIngredients] = useState<Ingredient[]>(
    initialValues?.ingredients && initialValues.ingredients.length > 0
      ? initialValues.ingredients
      : [makeEmptyIngredient()],
  );
  const [steps, setSteps] = useState<RecipeStep[]>(
    initialValues?.steps && initialValues.steps.length > 0
      ? initialValues.steps
      : [makeEmptyStep(1)],
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function updateIngredient(idx: number, patch: Partial<Ingredient>) {
    setIngredients((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    );
  }

  function removeIngredient(idx: number) {
    setIngredients((prev) =>
      prev.length <= 1 ? [makeEmptyIngredient()] : prev.filter((_, i) => i !== idx),
    );
  }

  function updateStep(idx: number, text: string) {
    setSteps((prev) =>
      prev.map((step, i) => (i === idx ? { ...step, text } : step)),
    );
  }

  function moveStep(idx: number, dir: -1 | 1) {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= steps.length) return;
    setSteps((prev) => {
      const copy = [...prev];
      const a = copy[idx];
      const b = copy[nextIdx];
      if (!a || !b) return prev;
      copy[idx] = b;
      copy[nextIdx] = a;
      return copy.map((s, i) => ({ ...s, order: i + 1 }));
    });
  }

  function removeStep(idx: number) {
    setSteps((prev) => {
      const filtered = prev.filter((_, i) => i !== idx);
      if (filtered.length === 0) return [makeEmptyStep(1)];
      return filtered.map((s, i) => ({ ...s, order: i + 1 }));
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('Recipe title is required.');
      return;
    }

    const cleanedIngredients = ingredients
      .map((ing) => ({
        ...ing,
        name: ing.name.trim(),
        unit: ing.unit?.trim() || null,
        notes: ing.notes?.trim() || null,
      }))
      .filter((ing) => ing.name.length > 0);

    const cleanedSteps = steps
      .map((s) => ({ ...s, text: s.text.trim() }))
      .filter((s) => s.text.length > 0)
      .map((s, i) => ({ ...s, order: i + 1 }));

    const parsedServings = Number(servings);
    const parsedPrep = prepMinutes.trim() ? Number(prepMinutes) : null;
    const parsedCook = cookMinutes.trim() ? Number(cookMinutes) : null;

    const tags = tagsText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const payload: RecipeInput = {
      title: trimmedTitle,
      sourceUrl: sourceUrl.trim() || null,
      sourceType,
      imagePath,
      remoteImageUrl: remoteImageUrl || null,
      servings:
        Number.isFinite(parsedServings) && parsedServings > 0 ? parsedServings : 4,
      prepMinutes:
        parsedPrep !== null && Number.isFinite(parsedPrep) && parsedPrep >= 0
          ? Math.round(parsedPrep)
          : null,
      cookMinutes:
        parsedCook !== null && Number.isFinite(parsedCook) && parsedCook >= 0
          ? Math.round(parsedCook)
          : null,
      ingredients: cleanedIngredients,
      steps: cleanedSteps,
      tags,
      isFavorite: initialValues?.isFavorite ?? false,
      notes: notes.trim() || null,
    };

    setSaving(true);
    try {
      await onSubmit(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save recipe');
      setSaving(false);
    }
  }

  const previewSrc = imagePath
    ? `/api/images/${encodeURIComponent(imagePath)}`
    : remoteImageUrl;

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {error ? (
        <ErrorBanner message={error} onDismiss={() => setError(null)} />
      ) : null}

      <Card className="space-y-4">
        <h2 className="text-lg font-bold cp-ink">Recipe Basics</h2>

        {previewSrc ? (
          <div className="w-full max-w-sm aspect-video rounded-xl overflow-hidden cp-surface-muted border cp-border">
            <img
              src={previewSrc}
              alt={title || 'Recipe preview'}
              className="w-full h-full object-cover"
            />
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label className="block text-sm font-semibold cp-ink" htmlFor="recipeTitle">
            Title *
          </label>
          <input
            id="recipeTitle"
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Garlic Butter Skillet Chicken"
            className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base font-medium"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1.5">
            <label className="block text-sm font-semibold cp-ink" htmlFor="servings">
              Servings
            </label>
            <input
              id="servings"
              type="number"
              min="0.5"
              step="0.5"
              value={servings}
              onChange={(e) => setServings(e.target.value)}
              className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-semibold cp-ink" htmlFor="prepMinutes">
              Prep (mins)
            </label>
            <input
              id="prepMinutes"
              type="number"
              min="0"
              value={prepMinutes}
              onChange={(e) => setPrepMinutes(e.target.value)}
              placeholder="15"
              className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-semibold cp-ink" htmlFor="cookMinutes">
              Cook (mins)
            </label>
            <input
              id="cookMinutes"
              type="number"
              min="0"
              value={cookMinutes}
              onChange={(e) => setCookMinutes(e.target.value)}
              placeholder="25"
              className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="block text-sm font-semibold cp-ink" htmlFor="tagsText">
              Tags (comma separated)
            </label>
            <input
              id="tagsText"
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="dinner, quick, high-protein"
              className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-semibold cp-ink" htmlFor="sourceUrl">
              Source URL (optional)
            </label>
            <input
              id="sourceUrl"
              type="url"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="https://..."
              className="w-full min-h-[48px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-base"
            />
          </div>
        </div>
      </Card>

      {/* Ingredients */}
      <Card className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-bold cp-ink">
            Ingredients ({ingredients.length})
          </h2>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setIngredients((prev) => [...prev, makeEmptyIngredient()])}
          >
            <Plus className="w-4 h-4" />
            Add Ingredient
          </Button>
        </div>

        <div className="space-y-3">
          {ingredients.map((ing, idx) => (
            <div
              key={ing.id}
              className="p-3 rounded-xl cp-surface-muted border cp-border grid grid-cols-12 gap-2 items-center"
            >
              <input
                type="number"
                step="any"
                min="0"
                aria-label="Quantity"
                value={ing.quantity ?? ''}
                onChange={(e) => {
                  const val = e.target.value.trim();
                  const num = val ? Number(val) : null;
                  updateIngredient(idx, {
                    quantity: num !== null && Number.isFinite(num) && num > 0 ? num : null,
                  });
                }}
                placeholder="Qty"
                className="col-span-4 sm:col-span-2 min-h-[44px] px-2.5 rounded-lg border cp-border cp-surface cp-ink text-sm"
              />
              <input
                type="text"
                aria-label="Unit"
                value={ing.unit ?? ''}
                onChange={(e) => updateIngredient(idx, { unit: e.target.value || null })}
                placeholder="Unit"
                className="col-span-4 sm:col-span-2 min-h-[44px] px-2.5 rounded-lg border cp-border cp-surface cp-ink text-sm"
              />
              <select
                aria-label="Aisle"
                value={ing.aisle}
                onChange={(e) => updateIngredient(idx, { aisle: e.target.value })}
                className="col-span-4 sm:col-span-2 min-h-[44px] px-2 rounded-lg border cp-border cp-surface cp-ink text-sm"
              >
                {AISLE_CATEGORIES.map((aisle) => (
                  <option key={aisle} value={aisle}>
                    {aisle}
                  </option>
                ))}
              </select>
              <input
                type="text"
                aria-label="Ingredient name"
                value={ing.name}
                onChange={(e) => updateIngredient(idx, { name: e.target.value })}
                placeholder="Ingredient name (e.g. chicken thighs)"
                className="col-span-10 sm:col-span-3 min-h-[44px] px-2.5 rounded-lg border cp-border cp-surface cp-ink text-sm font-medium"
              />
              <input
                type="text"
                aria-label="Prep notes"
                value={ing.notes ?? ''}
                onChange={(e) =>
                  updateIngredient(idx, { notes: e.target.value || null })
                }
                placeholder="Notes (e.g. diced)"
                className="col-span-10 sm:col-span-2 min-h-[44px] px-2.5 rounded-lg border cp-border cp-surface cp-ink text-sm"
              />
              <button
                type="button"
                aria-label="Remove ingredient"
                onClick={() => removeIngredient(idx)}
                className="col-span-2 sm:col-span-1 min-h-[44px] flex items-center justify-center rounded-lg hover:bg-black/10 cp-ink-muted cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      </Card>

      {/* Steps */}
      <Card className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-bold cp-ink">Steps ({steps.length})</h2>
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              setSteps((prev) => [...prev, makeEmptyStep(prev.length + 1)])
            }
          >
            <Plus className="w-4 h-4" />
            Add Step
          </Button>
        </div>

        <div className="space-y-3">
          {steps.map((step, idx) => (
            <div key={step.id} className="flex items-start gap-2">
              <span className="w-8 h-8 rounded-full cp-accent-soft font-bold text-sm flex items-center justify-center shrink-0 mt-2">
                {idx + 1}
              </span>
              <textarea
                rows={3}
                aria-label={`Step ${idx + 1}`}
                value={step.text}
                onChange={(e) => updateStep(idx, e.target.value)}
                placeholder="Describe this cooking step clearly..."
                className="flex-1 p-3 rounded-xl border cp-border cp-surface cp-ink text-base leading-relaxed"
              />
              <div className="flex flex-col gap-1 shrink-0">
                <button
                  type="button"
                  aria-label="Move step up"
                  disabled={idx === 0}
                  onClick={() => moveStep(idx, -1)}
                  className="w-9 h-9 rounded-lg border cp-border flex items-center justify-center disabled:opacity-30 hover:bg-[var(--cp-surface-muted)] cursor-pointer"
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  aria-label="Move step down"
                  disabled={idx === steps.length - 1}
                  onClick={() => moveStep(idx, 1)}
                  className="w-9 h-9 rounded-lg border cp-border flex items-center justify-center disabled:opacity-30 hover:bg-[var(--cp-surface-muted)] cursor-pointer"
                >
                  <ArrowDown className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  aria-label="Remove step"
                  onClick={() => removeStep(idx)}
                  className="w-9 h-9 rounded-lg border cp-border flex items-center justify-center hover:bg-black/10 cp-ink-muted cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* Notes */}
      <Card className="space-y-2">
        <label className="block text-sm font-semibold cp-ink" htmlFor="recipeNotes">
          Kitchen Notes (optional)
        </label>
        <textarea
          id="recipeNotes"
          rows={3}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Tips, swaps, or storage notes..."
          className="w-full p-3 rounded-xl border cp-border cp-surface cp-ink text-base"
        />
      </Card>

      {/* Sticky Action Bar */}
      <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
        {onCancel ? (
          <Button variant="secondary" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" size="lg" disabled={saving}>
          {saving ? 'Saving…' : submitLabel}
        </Button>
      </div>
    </form>
  );
}
