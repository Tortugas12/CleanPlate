import type { Ingredient } from './types';

const PREP_ADJECTIVES = new Set([
  'chopped',
  'diced',
  'minced',
  'sliced',
  'grated',
  'shredded',
  'crushed',
  'ground',
  'melted',
  'softened',
  'cubed',
  'halved',
  'quartered',
  'peeled',
  'seeded',
  'cored',
  'trimmed',
  'rinsed',
  'drained',
  'cooked',
  'uncooked',
  'raw',
  'fresh',
  'freshly',
  'dried',
  'finely',
  'roughly',
  'coarsely',
  'thinly',
  'thickly',
  'warm',
  'cold',
  'room-temperature',
  'unsalted',
  'salted',
  'extra-virgin',
  'virgin',
  'organic',
  'large',
  'medium',
  'small',
  'whole',
  'boneless',
  'skinless',
  'lean',
  'packed',
  'sifted',
  'beaten',
  'whisked',
  'optional',
]);

function singularizeWord(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith('ies') && word.length > 4) {
    return `${word.slice(0, -3)}y`;
  }
  if (word.endsWith('oes') && word.length > 4) {
    return word.slice(0, -2);
  }
  if (
    (word.endsWith('ches') ||
      word.endsWith('shes') ||
      word.endsWith('xes') ||
      word.endsWith('zes')) &&
    word.length > 4
  ) {
    return word.slice(0, -2);
  }
  if (word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us')) {
    return word.slice(0, -1);
  }
  return word;
}

/**
 * Normalizes an ingredient or pantry item name for reliable matching:
 * lowercase, strips parentheticals & punctuation, removes common prep adjectives,
 * and applies simple English singularization.
 */
export function normalizeIngredientName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const words = cleaned
    .split(/\s+/)
    .filter((w) => w.length > 0 && !PREP_ADJECTIVES.has(w))
    .map((w) => singularizeWord(w));

  return words.join(' ').trim() || cleaned;
}

export interface PantryMatchSummary {
  matchedIds: Set<string>;
  haveCount: number;
  totalCount: number;
  coverage: number; // 0..1
}

export function isIngredientInPantry(
  ingredientName: string,
  inStockNormalizedNames: Set<string>,
): boolean {
  const norm = normalizeIngredientName(ingredientName);
  if (!norm) return false;
  if (inStockNormalizedNames.has(norm)) return true;

  // Allow safe whole-word containment (e.g. pantry has "olive oil", recipe asks for "olive oil")
  // or pantry has "garlic", recipe asks for "garlic clove"
  for (const pantryNorm of inStockNormalizedNames) {
    if (pantryNorm.length < 3) continue;
    const escaped = pantryNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const wordBoundary = new RegExp(`\\b${escaped}\\b`);
    if (wordBoundary.test(norm)) {
      return true;
    }
  }
  return false;
}

export function computeRecipePantryMatch(
  ingredients: Ingredient[],
  inStockNormalizedNames: Set<string>,
): PantryMatchSummary {
  const matchedIds = new Set<string>();
  for (const ing of ingredients) {
    if (isIngredientInPantry(ing.name, inStockNormalizedNames)) {
      matchedIds.add(ing.id);
    }
  }
  const totalCount = ingredients.length;
  const haveCount = matchedIds.size;
  const coverage = totalCount > 0 ? haveCount / totalCount : 0;

  return {
    matchedIds,
    haveCount,
    totalCount,
    coverage,
  };
}
