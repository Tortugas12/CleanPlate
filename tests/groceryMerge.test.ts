import { describe, expect, it } from 'vitest';
import { mergeIngredientsForGroceries } from '@/domain/groceryMerge';
import { normalizeIngredientName } from '@/domain/pantryMatch';

describe('mergeIngredientsForGroceries', () => {
  it('sums duplicate ingredients with matching or compatible units across recipes', () => {
    const merged = mergeIngredientsForGroceries(
      [
        { name: 'Yellow onion, diced', quantity: 1, unit: null, sourceRecipeId: 'r1' },
        { name: 'Yellow onions', quantity: 2, unit: null, sourceRecipeId: 'r2' },
        { name: 'Olive oil', quantity: 2, unit: 'tbsp', sourceRecipeId: 'r1' },
        { name: 'Extra-virgin olive oil', quantity: 3, unit: 'tsp', sourceRecipeId: 'r2' },
        { name: 'Chicken breast', quantity: 8, unit: 'oz', sourceRecipeId: 'r1' },
        { name: 'Chicken breasts', quantity: 1, unit: 'lb', sourceRecipeId: 'r2' },
      ],
      { skipInPantry: false },
    );

    const onion = merged.find((i) => i.normalizedName === 'yellow onion');
    expect(onion?.quantity).toBe(3);
    expect(onion?.sourceRecipeIds).toEqual(['r1', 'r2']);
    expect(onion?.aisle).toBe('Produce');

    const oil = merged.find((i) => i.normalizedName === 'olive oil');
    expect(oil?.quantity).toBe(3);
    expect(oil?.unit).toBe('tbsp');

    const chicken = merged.find((i) => i.normalizedName === 'chicken breast');
    expect(chicken?.quantity).toBe(1.5);
    expect(chicken?.unit).toBe('lb');
    expect(chicken?.aisle).toBe('Meat & Seafood');
  });

  it('skips ingredients already in stock in the household pantry when skipInPantry is true', () => {
    const pantry = new Set([
      normalizeIngredientName('Salt'),
      normalizeIngredientName('Garlic'),
    ]);

    const merged = mergeIngredientsForGroceries(
      [
        { name: 'Kosher salt', quantity: 1, unit: 'tsp' },
        { name: 'Garlic cloves, minced', quantity: 4, unit: 'clove' },
        { name: 'Heavy cream', quantity: 1, unit: 'cup' },
      ],
      { inStockPantryNames: pantry, skipInPantry: true },
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]?.name).toBe('Heavy cream');
    expect(merged[0]?.aisle).toBe('Dairy & Eggs');
  });
});
