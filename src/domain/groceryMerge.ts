import { guessAisle } from './jsonld';
import { isIngredientInPantry, normalizeIngredientName } from './pantryMatch';
import { normalizeUnitKey } from './units';

export interface GroceryMergeInputItem {
  name: string;
  quantity: number | null;
  unit: string | null;
  aisle?: string | null;
  sourceRecipeId?: string | null;
}

export interface MergedGroceryItem {
  name: string;
  normalizedName: string;
  quantity: number | null;
  unit: string | null;
  aisle: string;
  sourceRecipeIds: string[];
}

const VOLUME_IN_TSP: Record<string, number> = {
  tsp: 1,
  tbsp: 3,
  'fl oz': 6,
  cup: 48,
  pt: 96,
  qt: 192,
};

const WEIGHT_IN_OZ: Record<string, number> = {
  oz: 1,
  lb: 16,
};

function combineCompatibleQuantities(
  qtyA: number | null,
  unitA: string | null,
  qtyB: number | null,
  unitB: string | null,
): { quantity: number | null; unit: string | null } | null {
  const normA = normalizeUnitKey(unitA);
  const normB = normalizeUnitKey(unitB);

  // Same unit (including both null)
  if (normA === normB) {
    if (qtyA !== null && qtyB !== null) {
      return {
        quantity: Number((qtyA + qtyB).toFixed(2)),
        unit: unitA ?? unitB,
      };
    }
    return {
      quantity: qtyA ?? qtyB,
      unit: unitA ?? unitB,
    };
  }

  // Compatible US volume units
  if (
    qtyA !== null &&
    qtyB !== null &&
    normA &&
    normB &&
    normA in VOLUME_IN_TSP &&
    normB in VOLUME_IN_TSP
  ) {
    const totalTsp =
      qtyA * VOLUME_IN_TSP[normA]! + qtyB * VOLUME_IN_TSP[normB]!;
    if (totalTsp >= 48) {
      return { quantity: Number((totalTsp / 48).toFixed(2)), unit: 'cup' };
    }
    if (totalTsp >= 3) {
      return { quantity: Number((totalTsp / 3).toFixed(2)), unit: 'tbsp' };
    }
    return { quantity: Number(totalTsp.toFixed(2)), unit: 'tsp' };
  }

  // Compatible US weight units
  if (
    qtyA !== null &&
    qtyB !== null &&
    normA &&
    normB &&
    normA in WEIGHT_IN_OZ &&
    normB in WEIGHT_IN_OZ
  ) {
    const totalOz = qtyA * WEIGHT_IN_OZ[normA]! + qtyB * WEIGHT_IN_OZ[normB]!;
    if (totalOz >= 16) {
      return { quantity: Number((totalOz / 16).toFixed(2)), unit: 'lb' };
    }
    return { quantity: Number(totalOz.toFixed(2)), unit: 'oz' };
  }

  // Compatible Metric volume/weight
  if (
    qtyA !== null &&
    qtyB !== null &&
    ((normA === 'ml' && normB === 'l') || (normA === 'l' && normB === 'ml'))
  ) {
    const totalMl =
      (normA === 'l' ? qtyA * 1000 : qtyA) +
      (normB === 'l' ? qtyB * 1000 : qtyB);
    return totalMl >= 1000
      ? { quantity: Number((totalMl / 1000).toFixed(2)), unit: 'L' }
      : { quantity: Math.round(totalMl), unit: 'ml' };
  }

  if (
    qtyA !== null &&
    qtyB !== null &&
    ((normA === 'g' && normB === 'kg') || (normA === 'kg' && normB === 'g'))
  ) {
    const totalG =
      (normA === 'kg' ? qtyA * 1000 : qtyA) +
      (normB === 'kg' ? qtyB * 1000 : qtyB);
    return totalG >= 1000
      ? { quantity: Number((totalG / 1000).toFixed(2)), unit: 'kg' }
      : { quantity: Math.round(totalG), unit: 'g' };
  }

  return null;
}

/**
 * Merges ingredients across one or more recipes into a deduplicated, aisle-sorted
 * grocery list, optionally skipping items already in stock in the household Pantry.
 */
export function mergeIngredientsForGroceries(
  items: GroceryMergeInputItem[],
  options?: {
    inStockPantryNames?: Set<string>;
    skipInPantry?: boolean;
  },
): MergedGroceryItem[] {
  const skipInPantry = options?.skipInPantry ?? true;
  const pantrySet = options?.inStockPantryNames ?? new Set<string>();

  const merged: MergedGroceryItem[] = [];

  for (const item of items) {
    const trimmedName = item.name.trim();
    if (!trimmedName) continue;

    const normalizedName = normalizeIngredientName(trimmedName);
    if (!normalizedName) continue;

    if (skipInPantry && isIngredientInPantry(trimmedName, pantrySet)) {
      continue;
    }

    const aisle = item.aisle?.trim() || guessAisle(trimmedName);
    const existing = merged.find((m) => {
      if (m.normalizedName !== normalizedName) return false;
      return (
        combineCompatibleQuantities(m.quantity, m.unit, item.quantity, item.unit) !==
        null
      );
    });

    if (existing) {
      const combined = combineCompatibleQuantities(
        existing.quantity,
        existing.unit,
        item.quantity,
        item.unit,
      );
      if (combined) {
        existing.quantity = combined.quantity;
        existing.unit = combined.unit;
      }
      if (
        item.sourceRecipeId &&
        !existing.sourceRecipeIds.includes(item.sourceRecipeId)
      ) {
        existing.sourceRecipeIds.push(item.sourceRecipeId);
      }
    } else {
      merged.push({
        name: trimmedName,
        normalizedName,
        quantity: item.quantity,
        unit: item.unit,
        aisle,
        sourceRecipeIds: item.sourceRecipeId ? [item.sourceRecipeId] : [],
      });
    }
  }

  return merged.sort(
    (a, b) => a.aisle.localeCompare(b.aisle) || a.name.localeCompare(b.name),
  );
}
