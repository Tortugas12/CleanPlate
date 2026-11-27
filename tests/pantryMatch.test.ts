import { describe, expect, it } from 'vitest';
import {
  computeRecipePantryMatch,
  normalizeIngredientName,
} from '@/domain/pantryMatch';
import type { Ingredient } from '@/domain/types';

describe('normalizeIngredientName', () => {
  it('strips prep adjectives, punctuation, and plural suffixes', () => {
    expect(normalizeIngredientName('Freshly chopped tomatoes')).toBe('tomato');
    expect(normalizeIngredientName('Unsalted butter, softened')).toBe('butter');
    expect(normalizeIngredientName('Extra-virgin olive oil')).toBe('olive oil');
    expect(normalizeIngredientName('Garlic cloves (minced)')).toBe('garlic clove');
    expect(normalizeIngredientName('Yellow onions, finely diced')).toBe(
      'yellow onion',
    );
  });
});

describe('computeRecipePantryMatch', () => {
  it('computes per-ingredient match status and recipe coverage', () => {
    const ingredients: Ingredient[] = [
      { id: '1', quantity: 2, unit: 'tbsp', name: 'extra-virgin olive oil', notes: null, aisle: 'Pantry & Dry Goods' },
      { id: '2', quantity: 3, unit: 'clove', name: 'garlic, minced', notes: null, aisle: 'Produce' },
      { id: '3', quantity: 1, unit: 'lb', name: 'chicken thighs', notes: null, aisle: 'Meat & Seafood' },
      { id: '4', quantity: 1, unit: 'tsp', name: 'kosher salt', notes: null, aisle: 'Spices' },
    ];

    const pantry = new Set([
      normalizeIngredientName('Olive Oil'),
      normalizeIngredientName('Garlic'),
      normalizeIngredientName('Salt'),
    ]);

    const result = computeRecipePantryMatch(ingredients, pantry);
    expect(result.haveCount).toBe(3);
    expect(result.totalCount).toBe(4);
    expect(result.coverage).toBe(0.75);
    expect(result.matchedIds.has('1')).toBe(true);
    expect(result.matchedIds.has('2')).toBe(true);
    expect(result.matchedIds.has('3')).toBe(false);
    expect(result.matchedIds.has('4')).toBe(true);
  });
});
