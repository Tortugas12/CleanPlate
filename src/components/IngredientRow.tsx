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
  inPantry?: boolean;
  checkable?: boolean;
  checked?: boolean;
  onToggleCheck?: () => void;
  fontSizePx?: number;
}

export function IngredientRow({
  ingredient,
  baseServings,
  targetServings,
  unitSystem,
  inPantry = false,
  checkable = false,
  checked = false,
  onToggleCheck,
  fontSizePx,
}: IngredientRowProps) {
  const scaledQty = scaleQuantity(
    ingredient.quantity,
    baseServings,
    targetServings,
  );
  const converted = convertUnit(scaledQty, ingredient.unit, unitSystem);
  const qtyText = formatQuantity(converted.quantity, {
    preferDecimal: converted.preferDecimal,
  });
  const unitText = converted.unit ? ` ${converted.unit}` : '';
  const measureText = `${qtyText}${unitText}`.trim();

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

        <div className={checked ? 'line-through' : ''}>
          {measureText ? (
            <span className="font-bold cp-ink mr-1.5">{measureText}</span>
          ) : null}
          <span className="cp-ink">{ingredient.name}</span>
          {ingredient.notes ? (
            <span className="cp-ink-muted">, {ingredient.notes}</span>
          ) : null}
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
