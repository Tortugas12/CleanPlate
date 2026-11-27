import type { UnitSystem } from './types';

export interface ConvertedMeasurement {
  quantity: number | null;
  unit: string | null;
  preferDecimal: boolean;
}

const VOLUME_TO_ML: Record<string, number> = {
  tsp: 4.92892,
  tbsp: 14.7868,
  'fl oz': 29.5735,
  cup: 236.588,
  pt: 473.176,
  qt: 946.353,
  ml: 1,
  l: 1000,
};

const WEIGHT_TO_G: Record<string, number> = {
  oz: 28.3495,
  lb: 453.592,
  g: 1,
  kg: 1000,
};

const CANONICAL_UNIT: Record<string, string> = {
  tsp: 'tsp',
  teaspoon: 'tsp',
  teaspoons: 'tsp',
  tbsp: 'tbsp',
  tablespoon: 'tbsp',
  tablespoons: 'tbsp',
  'fl oz': 'fl oz',
  'fluid ounce': 'fl oz',
  'fluid ounces': 'fl oz',
  cup: 'cup',
  cups: 'cup',
  pt: 'pt',
  pint: 'pt',
  pints: 'pt',
  qt: 'qt',
  quart: 'qt',
  quarts: 'qt',
  ml: 'ml',
  milliliter: 'ml',
  milliliters: 'ml',
  l: 'l',
  liter: 'l',
  liters: 'l',
  litre: 'l',
  litres: 'l',
  oz: 'oz',
  ounce: 'oz',
  ounces: 'oz',
  lb: 'lb',
  lbs: 'lb',
  pound: 'lb',
  pounds: 'lb',
  g: 'g',
  gram: 'g',
  grams: 'g',
  kg: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
};

export function normalizeUnitKey(unit: string | null): string | null {
  if (!unit) return null;
  const key = unit.trim().toLowerCase().replace(/\.$/, '');
  return CANONICAL_UNIT[key] ?? key;
}

export function isMetricUnit(unit: string | null): boolean {
  const key = normalizeUnitKey(unit);
  return key === 'ml' || key === 'l' || key === 'g' || key === 'kg';
}

export function isUsUnit(unit: string | null): boolean {
  const key = normalizeUnitKey(unit);
  return (
    key === 'tsp' ||
    key === 'tbsp' ||
    key === 'fl oz' ||
    key === 'cup' ||
    key === 'pt' ||
    key === 'qt' ||
    key === 'oz' ||
    key === 'lb'
  );
}

/**
 * Converts a quantity + unit into the requested measurement system (US or Metric).
 * Leaves unitless items and non-convertible units (clove, can, pinch, etc.) untouched.
 */
export function convertUnit(
  quantity: number | null,
  unit: string | null,
  targetSystem: UnitSystem,
): ConvertedMeasurement {
  if (quantity === null || !unit) {
    return { quantity, unit, preferDecimal: false };
  }

  const key = normalizeUnitKey(unit);
  if (!key) return { quantity, unit, preferDecimal: false };

  // Volume conversions
  if (key in VOLUME_TO_ML) {
    const ml = quantity * VOLUME_TO_ML[key]!;

    if (targetSystem === 'metric') {
      if (isMetricUnit(key)) {
        return {
          quantity,
          unit: key === 'l' ? 'L' : key,
          preferDecimal: true,
        };
      }
      if (ml >= 1000) {
        return {
          quantity: Math.round((ml / 1000) * 100) / 100,
          unit: 'L',
          preferDecimal: true,
        };
      }
      return {
        quantity: ml >= 10 ? Math.round(ml) : Math.round(ml * 10) / 10,
        unit: 'ml',
        preferDecimal: true,
      };
    }

    // Target is US
    if (isUsUnit(key)) {
      return { quantity, unit: key, preferDecimal: false };
    }
    if (ml >= 946.353 * 0.95) {
      return { quantity: ml / 946.353, unit: 'qt', preferDecimal: false };
    }
    if (ml >= 236.588 * 0.24) {
      return { quantity: ml / 236.588, unit: 'cup', preferDecimal: false };
    }
    if (ml >= 14.7868 * 0.95) {
      return { quantity: ml / 14.7868, unit: 'tbsp', preferDecimal: false };
    }
    return { quantity: ml / 4.92892, unit: 'tsp', preferDecimal: false };
  }

  // Weight conversions
  if (key in WEIGHT_TO_G) {
    const grams = quantity * WEIGHT_TO_G[key]!;

    if (targetSystem === 'metric') {
      if (isMetricUnit(key)) {
        return { quantity, unit: key, preferDecimal: true };
      }
      if (grams >= 1000) {
        return {
          quantity: Math.round((grams / 1000) * 100) / 100,
          unit: 'kg',
          preferDecimal: true,
        };
      }
      return {
        quantity: grams >= 10 ? Math.round(grams) : Math.round(grams * 10) / 10,
        unit: 'g',
        preferDecimal: true,
      };
    }

    // Target is US
    if (isUsUnit(key)) {
      return { quantity, unit: key, preferDecimal: false };
    }
    if (grams >= 453.592 * 0.95) {
      return { quantity: grams / 453.592, unit: 'lb', preferDecimal: false };
    }
    return { quantity: grams / 28.3495, unit: 'oz', preferDecimal: false };
  }

  // Non-convertible unit (clove, can, slice, etc.)
  return { quantity, unit, preferDecimal: false };
}
