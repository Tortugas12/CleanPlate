import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearGlutenFreeAdaptation,
  convertRecipeToGlutenFree,
  getEffectiveIngredients,
  hasGlutenFreeAdaptation,
} from '@/domain/glutenFree';
import {
  reconcileMissingGfAdditions,
  refineGlutenFreeSteps,
} from '@/server/extract/glutenFreeRefine';
import type { Ingredient, RecipeStep } from '@/domain/types';

afterEach(() => {
  vi.restoreAllMocks();
});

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

function mockOllamaJsonResponse(payload: unknown): void {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          `${JSON.stringify({ message: { content: JSON.stringify(payload) }, done: false })}\n`,
        ),
      );
      controller.enqueue(
        encoder.encode(
          `${JSON.stringify({ message: { content: '' }, done: true, eval_count: 90 })}\n`,
        ),
      );
      controller.close();
    },
  });

  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson' },
    }),
  );
}

describe('convertRecipeToGlutenFree (non-destructive)', () => {
  it('preserves original ingredient names and step text while setting gfReplacement and step.gfNote', () => {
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

    // Originals are preserved untouched
    expect(result.ingredients[0]).toMatchObject({
      id: '1',
      quantity: 2,
      unit: 'cup',
      name: 'all-purpose flour',
      gfReplacement: '1:1 gluten-free baking flour',
      notes: 'sifted',
    });
    expect(result.ingredients[1]?.name).toBe('spaghetti');
    expect(result.ingredients[1]?.gfReplacement).toBe('gluten-free spaghetti');
    expect(result.ingredients[2]?.name).toBe('low-sodium soy sauce');
    expect(result.ingredients[2]?.gfReplacement).toBe(
      'low-sodium tamari (gluten-free soy sauce)',
    );
    expect(result.ingredients[3]?.gfReplacement).toBe(
      'gluten-free panko breadcrumbs',
    );
    expect(result.ingredients[4]?.gfReplacement).toBe(
      'certified gluten-free rolled oats',
    );
    expect(result.ingredients[5]?.gfReplacement).toBe(
      'amber gluten-free beer or broth',
    );
    expect(result.ingredients[6]?.gfReplacement).toBe('brown rice or sorghum');

    // Original step text is untouched, while gfNote carries the swap guidance
    expect(result.steps[0]?.text).toBe(
      'Whisk the all-purpose flour with salt, then dredge the chicken in panko breadcrumbs.',
    );
    expect(result.steps[0]?.gfNote).toContain('1:1 gluten-free baking flour');
    expect(result.steps[0]?.gfNote).toContain('gluten-free panko breadcrumbs');
    expect(result.steps[1]?.text).toBe(
      'Boil spaghetti until al dente. Stir in soy sauce and simmer with beer.',
    );
    expect(result.steps[1]?.gfNote).toContain('gluten-free spaghetti');
    expect(result.steps[1]?.gfNote).toContain('tamari');
    expect(result.steps[1]?.gfNote).toContain('gluten-free beer or broth');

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
    expect(result.ingredients.every((i) => !i.gfReplacement)).toBe(true);
    expect(result.steps[0]?.gfNote).toBeUndefined();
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

  it('handles mixed GF flour and regular flour without corrupting GF flour or original step text', () => {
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
    expect(result.ingredients[0]?.gfReplacement).toBeUndefined();
    expect(result.ingredients[1]?.name).toBe('all-purpose flour');
    expect(result.ingredients[1]?.gfReplacement).toBe(
      '1:1 gluten-free baking flour',
    );
    expect(result.steps[0]?.text).toBe(
      'Combine almond flour and all-purpose flour in a bowl.',
    );
    expect(result.steps[0]?.gfNote).toContain('1:1 gluten-free baking flour');
    expect(result.steps[0]?.gfNote).not.toContain('almond');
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
    expect(result.steps[0]?.gfNote).toBeUndefined();
    expect(result.tags).toEqual(['dinner', 'high-protein']);
  });
});

describe('GF domain helpers', () => {
  const sampleIngredients: Ingredient[] = [
    {
      id: 'ing-1',
      quantity: 2,
      unit: 'cup',
      name: 'all-purpose flour',
      notes: 'sifted',
      aisle: 'Pantry & Dry Goods',
      gfReplacement: '1:1 gluten-free baking flour',
    },
    {
      id: 'ing-2',
      quantity: 1,
      unit: 'cup',
      name: 'buttermilk',
      notes: null,
      aisle: 'Dairy & Eggs',
      gfQuantity: 1.25,
      gfNotes: 'extra 1/4 cup for GF hydration',
    },
    {
      id: 'gf-add-1',
      quantity: 0.5,
      unit: 'tsp',
      name: 'xanthan gum',
      notes: 'Added for gluten-free binding',
      aisle: 'Other',
      isGfAddition: true,
    },
  ];

  const sampleSteps: RecipeStep[] = [
    {
      id: 'step-1',
      order: 1,
      text: 'Whisk flour and buttermilk together.',
      gfNote: 'Use 1:1 GF flour, whisk in 1/2 tsp xanthan gum, and rest 15 minutes.',
    },
  ];

  it('detects GF adaptation via hasGlutenFreeAdaptation', () => {
    expect(
      hasGlutenFreeAdaptation({
        ingredients: sampleIngredients,
        steps: sampleSteps,
      }),
    ).toBe(true);

    expect(
      hasGlutenFreeAdaptation({
        ingredients: [makeIngredient('1', 'chicken', 1, 'lb')],
        steps: makeSteps(['Roast chicken.']),
      }),
    ).toBe(false);

    // Detects step-only GF note too
    expect(
      hasGlutenFreeAdaptation({
        ingredients: [makeIngredient('1', 'rice', 1, 'cup')],
        steps: [{ id: 's1', order: 1, text: 'Cook rice.', gfNote: 'Verify GF broth.' }],
      }),
    ).toBe(true);
  });

  it('resolves getEffectiveIngredients for both gf and original views', () => {
    const gfView = getEffectiveIngredients(sampleIngredients, 'gf');
    expect(gfView).toHaveLength(3);
    expect(gfView[0]?.name).toBe('1:1 gluten-free baking flour');
    expect(gfView[0]?.quantity).toBe(2);
    expect(gfView[1]?.name).toBe('buttermilk');
    expect(gfView[1]?.quantity).toBe(1.25);
    expect(gfView[1]?.notes).toBe('extra 1/4 cup for GF hydration');
    expect(gfView[2]?.name).toBe('xanthan gum');
    expect(gfView[2]?.isGfAddition).toBe(true);

    const origView = getEffectiveIngredients(sampleIngredients, 'original');
    expect(origView).toHaveLength(2);
    expect(origView[0]?.name).toBe('all-purpose flour');
    expect(origView[1]?.quantity).toBe(1);
    expect(origView[1]?.notes).toBeNull();
  });

  it('strips all GF metadata, GF-only rows, step notes, and GF tags in clearGlutenFreeAdaptation', () => {
    const cleared = clearGlutenFreeAdaptation({
      ingredients: sampleIngredients,
      steps: sampleSteps,
      tags: ['Baking', 'gluten-free', 'GF'],
    });

    expect(cleared.ingredients).toHaveLength(2);
    expect(cleared.ingredients[0]).toEqual({
      id: 'ing-1',
      quantity: 2,
      unit: 'cup',
      name: 'all-purpose flour',
      notes: 'sifted',
      aisle: 'Pantry & Dry Goods',
    });
    expect(cleared.ingredients[1]?.quantity).toBe(1);
    expect(cleared.steps).toEqual([
      {
        id: 'step-1',
        order: 1,
        text: 'Whisk flour and buttermilk together.',
      },
    ]);
    expect(cleared.tags).toEqual(['Baking']);
    expect(hasGlutenFreeAdaptation(cleared)).toBe(false);
  });
});

describe('refineGlutenFreeSteps & reconcileMissingGfAdditions', () => {
  it('returns structured addedIngredients, ingredientAdjustments, stepNotes, and strips parentheticals', async () => {
    mockOllamaJsonResponse({
      addedIngredients: [
        {
          quantity: 0.5,
          unit: 'tsp',
          name: 'xanthan gum (skip if blend includes it)',
          notes: null,
          aisle: 'Pantry & Dry Goods',
        },
      ],
      ingredientAdjustments: [
        {
          id: 'ing-1',
          matchName: 'all-purpose flour',
          gfReplacement: '1:1 gluten-free baking flour ((250g))',
          gfNotes: null,
        },
        {
          id: 'ing-2',
          matchName: 'buttermilk',
          gfQuantity: 1.25,
          gfNotes: 'increased by 1/4 cup for GF hydration',
        },
      ],
      stepNotes: [
        {
          stepNumber: 1,
          note: 'Whisk in 1/2 tsp xanthan gum with the dry ingredients and let batter rest 15 minutes.',
        },
        {
          stepNumber: 2,
          note: 'Lower oven to 325°F and bake 38 minutes until a toothpick comes out clean.',
        },
      ],
      prepMinutes: 25,
      cookMinutes: 38,
      adjustments: [
        'Added 1/2 tsp xanthan gum for gluten-free binding',
        'Increased buttermilk by 1/4 cup to hydrate gluten-free flour',
        'Added 15-minute batter rest before baking (+15m prep)',
      ],
      notes: 'Let cool completely in the pan so the gluten-free crumb sets.',
    });

    let validatingCalled = false;
    const refined = await refineGlutenFreeSteps(
      {
        title: 'Vanilla Cake',
        prepMinutes: 10,
        cookMinutes: 30,
        ingredients: [
          {
            id: 'ing-1',
            quantity: 2,
            unit: 'cup',
            name: 'all-purpose flour',
            gfReplacement: '1:1 gluten-free baking flour',
            notes: null,
            aisle: 'Pantry & Dry Goods',
          },
          {
            id: 'ing-2',
            quantity: 1,
            unit: 'cup',
            name: 'buttermilk',
            notes: null,
            aisle: 'Dairy & Eggs',
          },
        ],
        steps: ['Mix batter.', 'Bake at 350°F for 30 minutes.'],
        changes: [
          {
            original: 'all-purpose flour',
            replacement: '1:1 gluten-free baking flour',
          },
        ],
      },
      {
        onValidating: () => {
          validatingCalled = true;
        },
      },
    );

    expect(validatingCalled).toBe(true);
    expect(refined.prepMinutes).toBe(25);
    expect(refined.cookMinutes).toBe(38);
    expect(refined.adjustments).toHaveLength(3);
    expect(refined.addedIngredients).toHaveLength(1);
    expect(refined.addedIngredients[0]).toMatchObject({
      quantity: 0.5,
      unit: 'tsp',
      name: 'xanthan gum',
      notes: 'skip if blend includes it',
      aisle: 'Pantry & Dry Goods',
      isGfAddition: true,
    });
    expect(refined.ingredientAdjustments).toHaveLength(2);
    expect(refined.ingredientAdjustments[0]).toMatchObject({
      id: 'ing-1',
      gfReplacement: '1:1 gluten-free baking flour',
      gfNotes: '250g',
    });
    expect(refined.ingredientAdjustments[1]).toMatchObject({
      id: 'ing-2',
      gfQuantity: 1.25,
      gfNotes: 'increased by 1/4 cup for GF hydration',
    });
    expect(refined.stepNotes).toHaveLength(2);
    expect(refined.notes).toContain('gluten-free crumb');
  });

  it('reconciles messy AI output when Ollama mentions xanthan gum in adjustments but returns addedIngredients: []', async () => {
    mockOllamaJsonResponse({
      addedIngredients: [],
      ingredientAdjustments: [],
      stepNotes: [
        {
          stepNumber: 2,
          note: 'Bake 5 minutes longer until golden.',
        },
      ],
      adjustments: [
        'Add 1/2 tsp xanthan gum to help bind the gluten-free batter.',
      ],
      notes: 'Let the brownies cool completely before slicing.',
    });

    const refined = await refineGlutenFreeSteps({
      title: 'Fudgy Brownies',
      prepMinutes: 10,
      cookMinutes: 25,
      ingredients: [
        {
          id: 'ing-1',
          quantity: 1,
          unit: 'cup',
          name: 'all-purpose flour',
          gfReplacement: '1:1 gluten-free baking flour',
          notes: null,
          aisle: 'Pantry & Dry Goods',
        },
      ],
      steps: [
        'Whisk the flour, cocoa powder, and salt in a bowl.',
        'Bake at 350°F for 25 minutes.',
      ],
      changes: [
        {
          original: 'all-purpose flour',
          replacement: '1:1 gluten-free baking flour',
        },
      ],
    });

    expect(refined.addedIngredients).toHaveLength(1);
    expect(refined.addedIngredients[0]).toMatchObject({
      quantity: 0.5,
      unit: 'tsp',
      name: 'xanthan gum',
      isGfAddition: true,
    });
    const step1Note = refined.stepNotes.find((sn) => sn.stepNumber === 1);
    expect(step1Note?.note.toLowerCase()).toContain('xanthan gum');
  });

  it('does not duplicate xanthan gum in reconcileMissingGfAdditions if already present', () => {
    const result = reconcileMissingGfAdditions({
      existingIngredients: [{ name: 'xanthan gum' }],
      steps: ['Whisk dry ingredients.'],
      addedIngredients: [],
      stepNotes: [],
      adjustments: ['Add 1/2 tsp xanthan gum for binding.'],
      notes: null,
    });

    expect(result.addedIngredients).toHaveLength(0);
    expect(result.stepNotes).toHaveLength(0);
  });
});
