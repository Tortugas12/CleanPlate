'use client';

import React from 'react';
import { Check } from 'lucide-react';
import { formatQuantity, scaleQuantity } from '@/domain/scaling';
import { convertUnit } from '@/domain/units';
import type { Ingredient, UnitSystem } from '@/domain/types';

interface IngredientRowProps {
  ingredient: Ingredient;
  baseServings: number;
  targetServings: number;
  unitSystem: UnitSystem;
  viewMode?: 'gf' | 'original';
  inPantry?: boolean;
  checkable?: boolean;
  checked?: boolean;
  onToggleCheck?: () => void;
  fontSizePx?: number;
}

function formatScaledMeasure(
  quantity: number | null,
  unit: string | null,
  baseServings: number,
  targetServings: number,
  unitSystem: UnitSystem,
): string {
  const scaledQty = scaleQuantity(quantity, baseServings, targetServings);
  const converted = convertUnit(scaledQty, unit, unitSystem);
  const qtyText = formatQuantity(converted.quantity, {
    preferDecimal: converted.preferDecimal,
  });
  const unitText = converted.unit ? ` ${converted.unit}` : '';
  return `${qtyText}${unitText}`.trim();
}

export function IngredientRow({
  ingredient,
  baseServings,
  targetServings,
  unitSystem,
  viewMode = 'original',
  inPantry = false,
  checkable = false,
  checked = false,
  onToggleCheck,
  fontSizePx,
}: IngredientRowProps) {
  const originalMeasure = formatScaledMeasure(
    ingredient.quantity,
    ingredient.unit,
    baseServings,
    targetServings,
    unitSystem,
  );

  const isGfView = viewMode === 'gf';
  const isGfAddition = isGfView && Boolean(ingredient.isGfAddition);
  const hasGfOverride =
    isGfView &&
    !isGfAddition &&
    Boolean(
      ingredient.gfReplacement?.trim() ||
        ingredient.gfQuantity != null ||
        ingredient.gfUnit?.trim() ||
        ingredient.gfNotes?.trim(),
    );

  const gfMeasure = hasGfOverride
    ? formatScaledMeasure(
        ingredient.gfQuantity ?? ingredient.quantity,
        ingredient.gfUnit?.trim() ? ingredient.gfUnit : ingredient.unit,
        baseServings,
        targetServings,
        unitSystem,
      )
    : originalMeasure;
  const gfName = ingredient.gfReplacement?.trim() || ingredient.name;
  const gfNotes = ingredient.gfNotes?.trim() || ingredient.notes;

  const content = (
    <div
      className={`flex items-start justify-between gap-3 py-3 px-3 rounded-xl transition-colors ${
        checkable ? 'hover:bg-[var(--cp-surface-muted)] cursor-pointer' : ''
      } ${checked ? 'opacity-50' : ''}`}
      style={
        fontSizePx
          ? { fontSize: `${fontSizePx}px`, lineHeight: 1.45 }
          : undefined
      }
    >
      <div className="flex items-start gap-3 min-w-0">
        {checkable ? (
          <span
            className={`w-6 h-6 mt-0.5 rounded-lg border-2 flex items-center justify-center shrink-0 transition-colors ${
              checked
                ? 'bg-[#2E7D5B] border-[#2E7D5B] text-white'
                : 'cp-border cp-surface'
            }`}
            aria-hidden="true"
          >
            {checked ? <Check className="w-4 h-4 stroke-[3]" /> : null}
          </span>
        ) : null}

        <div className={`min-w-0 ${checked ? 'line-through' : ''}`}>
          {isGfAddition ? (
            <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1">
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold leading-tight cp-gf-badge align-middle">
                GF Added
              </span>
              {originalMeasure ? (
                <span className="font-bold cp-gf-text">{originalMeasure}</span>
              ) : null}
              <span className="font-semibold cp-gf-text">{ingredient.name}</span>
              {ingredient.notes ? (
                <span className="cp-gf-text opacity-85">
                  , {ingredient.notes}
                </span>
              ) : null}
            </div>
          ) : hasGfOverride ? (
            <div className="space-y-0.5">
              <div className="text-[0.88em] line-through cp-ink-muted">
                {originalMeasure ? (
                  <span className="font-semibold mr-1.5">{originalMeasure}</span>
                ) : null}
                <span>{ingredient.name}</span>
                {ingredient.notes ? <span>, {ingredient.notes}</span> : null}
              </div>
              <div className="cp-gf-text">
                {gfMeasure ? (
                  <span className="font-bold mr-1.5">{gfMeasure}</span>
                ) : null}
                <span className="font-semibold">{gfName}</span>
                {gfNotes ? (
                  <span className="opacity-85">, {gfNotes}</span>
                ) : null}
              </div>
            </div>
          ) : (
            <div>
              {originalMeasure ? (
                <span className="font-bold cp-ink mr-1.5">
                  {originalMeasure}
                </span>
              ) : null}
              <span className="cp-ink">{ingredient.name}</span>
              {ingredient.notes ? (
                <span className="cp-ink-muted">, {ingredient.notes}</span>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {inPantry ? (
        <span className="shrink-0 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold cp-pantry-badge">
          <Check className="w-3.5 h-3.5" />
          Pantry
        </span>
      ) : null}
    </div>
  );

  if (checkable && onToggleCheck) {
    return (
      <button
        type="button"
        onClick={onToggleCheck}
        role="checkbox"
        aria-checked={checked}
        className="w-full text-left"
      >
        {content}
      </button>
    );
  }

  return content;
}
