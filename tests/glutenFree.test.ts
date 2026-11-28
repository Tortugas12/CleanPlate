import { describe, expect, it } from 'vitest';
import { convertRecipeToGlutenFree } from '@/domain/glutenFree';
import type { Ingredient, RecipeStep } from '@/domain/types';

function makeIngredient(
  id: string,
  name: string,
  quantity: number | null = 1,
  unit: string | null = 'cup',
  notes: string | null = null,
): Ingredient {
  return {
    id,
    quantity,
    unit,
    name,
    notes,
    aisle: 'Pantry & Dry Goods',
  };
}

function makeSteps(texts: string[]): RecipeStep[] {
  return texts.map((text, idx) => ({
    id: `step-${idx + 1}`,
    order: idx + 1,
    text,
  }));
}

describe('convertRecipeToGlutenFree', () => {
  it('swaps common gluten ingredients while preserving quantities, units, and notes', () => {
    const result = convertRecipeToGlutenFree({
      ingredients: [
        makeIngredient('1', 'all-purpose flour', 2, 'cup', 'sifted'),
        makeIngredient('2', 'spaghetti', 12, 'oz', null),
        makeIngredient('3', 'low-sodium soy sauce', 3, 'tbsp', null),
        makeIngredient('4', 'panko breadcrumbs', 0.5, 'cup', 'toasted'),
        makeIngredient('5', 'rolled oats', 1, 'cup', null),
        makeIngredient('6', 'amber beer', 12, 'fl oz', null),
        makeIngredient('7', 'pearl barley', 0.75, 'cup', 'rinsed'),
      ],
      steps: makeSteps([
        'Whisk the all-purpose flour with salt, then dredge the chicken in panko breadcrumbs.',
        'Boil spaghetti until al dente. Stir in soy sauce and simmer with beer.',
      ]),
      tags: ['Dinner', 'Comfort Food'],
    });

    expect(result.alreadyGlutenFree).toBe(false);
    expect(result.changes).toHaveLength(7);

    expect(result.ingredients[0]).toMatchObject({
      id: '1',
      quantity: 2,
      unit: 'cup',
      name: '1:1 gluten-free baking flour',
      notes: 'sifted',
    });
    expect(result.ingredients[1]?.name).toBe('gluten-free spaghetti');
    expect(result.ingredients[2]?.name).toBe(
      'low-sodium tamari (gluten-free soy sauce)',
    );
    expect(result.ingredients[3]?.name).toBe('gluten-free panko breadcrumbs');
    expect(result.ingredients[4]?.name).toBe('certified gluten-free rolled oats');
    expect(result.ingredients[5]?.name).toBe('amber gluten-free beer or broth');
    expect(result.ingredients[6]?.name).toBe('brown rice or sorghum');

    expect(result.steps[0]?.text).toContain('1:1 gluten-free baking flour');
    expect(result.steps[0]?.text).toContain('gluten-free panko breadcrumbs');
    expect(result.steps[1]?.text).toContain('gluten-free spaghetti');
    expect(result.steps[1]?.text).toContain('tamari');
    expect(result.steps[1]?.text).toContain('gluten-free beer or broth');

    expect(result.tags).toEqual(['Dinner', 'Comfort Food', 'gluten-free']);
  });

  it('skips ingredients that are already gluten-free', () => {
    const result = convertRecipeToGlutenFree({
      ingredients: [
        makeIngredient('1', 'tamari', 2, 'tbsp'),
        makeIngredient('2', 'almond flour', 1.5, 'cup'),
        makeIngredient('3', 'corn tortillas', 8, null),
        makeIngredient('4', 'gluten-free pasta', 12, 'oz'),
        makeIngredient('5', 'rice noodles', 8, 'oz'),
      ],
      steps: makeSteps([
        'Toss the gluten-free pasta with tamari and serve with warm corn tortillas.',
      ]),
      tags: ['weeknight'],
    });

    expect(result.alreadyGlutenFree).toBe(true);
    expect(result.changes).toHaveLength(0);
    expect(result.ingredients.map((i) => i.name)).toEqual([
      'tamari',
      'almond flour',
      'corn tortillas',
      'gluten-free pasta',
      'rice noodles',
    ]);
    expect(result.tags).toEqual(['weeknight']);
  });

  it('deduplicates gluten-free tag case-insensitively', () => {
    const result = convertRecipeToGlutenFree({
      ingredients: [makeIngredient('1', 'soy sauce', 2, 'tbsp')],
      steps: makeSteps(['Add soy sauce to the skillet.']),
      tags: ['Asian', 'Gluten-Free'],
    });

    expect(result.changes).toHaveLength(1);
    expect(result.tags).toEqual(['Asian', 'Gluten-Free']);
  });

  it('handles mixed GF flour and regular flour without corrupting GF flour in steps', () => {
    const result = convertRecipeToGlutenFree({
      ingredients: [
        makeIngredient('1', 'almond flour', 1, 'cup'),
        makeIngredient('2', 'all-purpose flour', 0.5, 'cup'),
      ],
      steps: makeSteps([
        'Combine almond flour and all-purpose flour in a bowl.',
      ]),
      tags: ['baking'],
    });

    expect(result.changes).toHaveLength(1);
    expect(result.ingredients[0]?.name).toBe('almond flour');
    expect(result.ingredients[1]?.name).toBe('1:1 gluten-free baking flour');
    expect(result.steps[0]?.text).toBe(
      'Combine almond flour and 1:1 gluten-free baking flour in a bowl.',
    );
  });

  it('handles recipes with zero gluten ingredients cleanly', () => {
    const result = convertRecipeToGlutenFree({
      ingredients: [
        makeIngredient('1', 'chicken thighs', 1.5, 'lb'),
        makeIngredient('2', 'olive oil', 2, 'tbsp'),
        makeIngredient('3', 'garlic cloves', 4, null, 'minced'),
      ],
      steps: makeSteps(['Sear chicken thighs in olive oil with minced garlic.']),
      tags: ['dinner', 'high-protein'],
    });

    expect(result.alreadyGlutenFree).toBe(true);
    expect(result.changes).toEqual([]);
    expect(result.steps[0]?.text).toBe(
      'Sear chicken thighs in olive oil with minced garlic.',
    );
    expect(result.tags).toEqual(['dinner', 'high-protein']);
  });

  it('preserves sentence capitalization when updating step text', () => {
    const result = convertRecipeToGlutenFree({
      ingredients: [
        makeIngredient('1', 'flour tortillas', 6, null),
        makeIngredient('2', 'bread flour', 2, 'cup'),
      ],
      steps: makeSteps([
        'Flour tortillas should be warmed first.',
        'Bread flour gives structure to the dough.',
      ]),
      tags: [],
    });

    expect(result.steps[0]?.text).toBe(
      'Corn tortillas or gluten-free tortillas should be warmed first.',
    );
    expect(result.steps[1]?.text).toBe(
      'Gluten-free bread flour blend gives structure to the dough.',
    );
  });
});
