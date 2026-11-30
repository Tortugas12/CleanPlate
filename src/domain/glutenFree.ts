import type { Ingredient, RecipeStep } from './types';

export interface GlutenFreeChange {
  original: string;
  replacement: string;
}

export interface GlutenFreeConversionResult {
  ingredients: Ingredient[];
  steps: RecipeStep[];
  tags: string[];
  changes: GlutenFreeChange[];
  alreadyGlutenFree: boolean;
}

interface GlutenFreeRule {
  id: string;
  pattern: RegExp;
  replacement: string;
  stepPattern?: RegExp;
  stepReplacement?: string;
}

const ALREADY_GF_MARKERS: RegExp[] = [
  /\bgluten[- ]?free\b/i,
  /\bgf\b/i,
  /\btamari\b/i,
  /\balmond flour\b/i,
  /\bcoconut flour\b/i,
  /\brice flour\b/i,
  /\bglutinous rice flour\b/i,
  /\bsweet rice flour\b/i,
  /\bcorn tortilla(s)?\b/i,
  /\bcorn ?starch\b/i,
  /\bcornmeal\b/i,
  /\bbuckwheat\b/i,
  /\bchickpea flour\b/i,
  /\bgarbanzo flour\b/i,
  /\brice noodles?\b/i,
  /\bvermicelli rice\b/i,
  /\bglass noodles?\b/i,
  /\btapioca (flour|starch)\b/i,
  /\bcassava flour\b/i,
  /\bpotato (flour|starch)\b/i,
  /\barrowroot\b/i,
  /\bsorghum flour\b/i,
  /\bteff flour\b/i,
  /\bmillet flour\b/i,
  /\bquinoa flour\b/i,
  /\bcertified gf\b/i,
];

/**
 * Ordered from most specific multi-word phrases to general single-word terms.
 * Covers ~55 common gluten-containing ingredients.
 */
const GLUTEN_FREE_RULES: GlutenFreeRule[] = [
  // Flours & baking mixes
  {
    id: 'all-purpose-flour',
    pattern: /\ball[- ]purpose flour\b/i,
    replacement: '1:1 gluten-free baking flour',
    stepPattern: /\b(all[- ]purpose )?flour\b/i,
  },
  {
    id: 'ap-flour',
    pattern: /\bap flour\b/i,
    replacement: '1:1 gluten-free baking flour',
    stepPattern: /\b(ap )?flour\b/i,
  },
  {
    id: 'plain-flour',
    pattern: /\bplain flour\b/i,
    replacement: '1:1 gluten-free baking flour',
    stepPattern: /\b(plain )?flour\b/i,
  },
  {
    id: 'unbleached-flour',
    pattern: /\b(unbleached|bleached) (white )?flour\b/i,
    replacement: '1:1 gluten-free baking flour',
    stepPattern: /\b((unbleached|bleached) (white )?)?flour\b/i,
  },
  {
    id: 'bread-flour',
    pattern: /\bbread flour\b/i,
    replacement: 'gluten-free bread flour blend',
    stepPattern: /\b(bread )?flour\b/i,
  },
  {
    id: 'cake-flour',
    pattern: /\bcake flour\b/i,
    replacement: 'gluten-free cake flour blend',
    stepPattern: /\b(cake )?flour\b/i,
  },
  {
    id: 'pastry-flour',
    pattern: /\bpastry flour\b/i,
    replacement: '1:1 gluten-free baking flour',
    stepPattern: /\b(pastry )?flour\b/i,
  },
  {
    id: 'self-rising-flour',
    pattern: /\bself[- ]?rising flour\b/i,
    replacement: 'gluten-free self-rising flour',
    stepPattern: /\b(self[- ]?rising )?flour\b/i,
  },
  {
    id: 'whole-wheat-flour',
    pattern: /\b(white )?whole[- ]wheat flour\b/i,
    replacement: '1:1 gluten-free baking flour',
    stepPattern: /\b((white )?whole[- ]wheat )?flour\b/i,
  },
  {
    id: 'wheat-flour',
    pattern: /\bwheat flour\b/i,
    replacement: '1:1 gluten-free baking flour',
    stepPattern: /\b(wheat )?flour\b/i,
  },
  {
    id: 'spelt-flour',
    pattern: /\bspelt flour\b/i,
    replacement: '1:1 gluten-free baking flour',
  },
  {
    id: 'rye-flour',
    pattern: /\brye flour\b/i,
    replacement: 'buckwheat or 1:1 gluten-free flour',
  },
  {
    id: 'barley-flour',
    pattern: /\bbarley flour\b/i,
    replacement: 'sorghum or 1:1 gluten-free flour',
  },
  {
    id: 'semolina',
    pattern: /\bsemolina( flour)?\b/i,
    replacement: 'fine cornmeal or gluten-free flour',
  },
  {
    id: 'bisquick',
    pattern: /\bbisquick\b/i,
    replacement: 'gluten-free baking mix',
  },

  // Sauces & Condiments
  {
    id: 'soy-sauce',
    pattern: /\bsoy sauce\b/i,
    replacement: 'tamari (gluten-free soy sauce)',
    stepReplacement: 'tamari',
  },
  {
    id: 'teriyaki-sauce',
    pattern: /\bteriyaki sauce\b/i,
    replacement: 'gluten-free teriyaki sauce',
  },
  {
    id: 'hoisin-sauce',
    pattern: /\bhoisin sauce\b/i,
    replacement: 'gluten-free hoisin sauce',
  },
  {
    id: 'oyster-sauce',
    pattern: /\boyster sauce\b/i,
    replacement: 'gluten-free oyster sauce',
  },
  {
    id: 'worcestershire-sauce',
    pattern: /\bworcestershire( sauce)?\b/i,
    replacement: 'gluten-free Worcestershire sauce',
  },
  {
    id: 'gochujang',
    pattern: /\bgochujang\b/i,
    replacement: 'gluten-free gochujang',
  },
  {
    id: 'malt-vinegar',
    pattern: /\bmalt vinegar\b/i,
    replacement: 'apple cider vinegar',
  },

  // Breadcrumbs & Coatings
  {
    id: 'panko-breadcrumbs',
    pattern: /\bpanko( bread ?crumbs?)?\b/i,
    replacement: 'gluten-free panko breadcrumbs',
  },
  {
    id: 'italian-breadcrumbs',
    pattern: /\bitalian[- ]style bread ?crumbs?\b|\bitalian bread ?crumbs?\b/i,
    replacement: 'gluten-free Italian breadcrumbs',
  },
  {
    id: 'breadcrumbs',
    pattern: /\bbread ?crumbs?\b/i,
    replacement: 'gluten-free breadcrumbs',
  },
  {
    id: 'matzo-meal',
    pattern: /\bmatzo meal\b/i,
    replacement: 'gluten-free matzo-style meal',
  },

  // Pasta & Noodles
  {
    id: 'lasagna-noodles',
    pattern: /\blasagn[ae]( noodles?| sheets?)?\b/i,
    replacement: 'gluten-free lasagna noodles',
  },
  {
    id: 'egg-noodles',
    pattern: /\begg noodles?\b/i,
    replacement: 'gluten-free egg noodles',
  },
  {
    id: 'ramen-noodles',
    pattern: /\bramen( noodles?)?\b/i,
    replacement: 'rice ramen noodles (gluten-free)',
  },
  {
    id: 'udon-noodles',
    pattern: /\budon( noodles?)?\b/i,
    replacement: 'gluten-free udon or rice noodles',
  },
  {
    id: 'soba-noodles',
    pattern: /\bsoba( noodles?)?\b/i,
    replacement: '100% buckwheat soba noodles (certified gluten-free)',
  },
  {
    id: 'lo-mein-noodles',
    pattern: /\b(lo mein|chow mein) noodles?\b/i,
    replacement: 'gluten-free rice or stir-fry noodles',
  },
  {
    id: 'wonton-wrappers',
    pattern: /\b(wonton|dumpling|gyoza) wrappers?\b/i,
    replacement: 'gluten-free wrappers or rice paper',
  },
  {
    id: 'gnocchi',
    pattern: /\bgnocchi\b/i,
    replacement: 'gluten-free potato gnocchi',
  },
  {
    id: 'orzo',
    pattern: /\borzo( pasta)?\b/i,
    replacement: 'gluten-free orzo or arborio rice',
  },
  {
    id: 'spaghetti',
    pattern: /\bspaghetti\b/i,
    replacement: 'gluten-free spaghetti',
  },
  {
    id: 'penne',
    pattern: /\bpenne( pasta)?\b/i,
    replacement: 'gluten-free penne',
  },
  {
    id: 'macaroni',
    pattern: /\b(elbow )?macaroni\b/i,
    replacement: 'gluten-free macaroni',
  },
  {
    id: 'fettuccine',
    pattern: /\bfettuccin[ei]\b/i,
    replacement: 'gluten-free fettuccine',
  },
  {
    id: 'linguine',
    pattern: /\blinguin[ei]\b/i,
    replacement: 'gluten-free linguine',
  },
  {
    id: 'rigatoni',
    pattern: /\brigatoni\b/i,
    replacement: 'gluten-free rigatoni',
  },
  {
    id: 'fusilli',
    pattern: /\bfusilli\b/i,
    replacement: 'gluten-free fusilli',
  },
  {
    id: 'farfalle',
    pattern: /\bfarfalle\b/i,
    replacement: 'gluten-free farfalle',
  },
  {
    id: 'pasta',
    pattern: /\bpasta\b/i,
    replacement: 'gluten-free pasta',
  },

  // Breads, Tortillas, Crusts, & Baked Items
  {
    id: 'flour-tortillas',
    pattern: /\bflour tortillas?\b/i,
    replacement: 'corn tortillas or gluten-free tortillas',
  },
  {
    id: 'tortillas',
    pattern: /\btortillas?\b/i,
    replacement: 'corn tortillas',
  },
  {
    id: 'pita-bread',
    pattern: /\bpita( bread| pockets?)?\b/i,
    replacement: 'gluten-free pita bread',
  },
  {
    id: 'naan',
    pattern: /\bnaan( bread)?\b/i,
    replacement: 'gluten-free flatbread',
  },
  {
    id: 'hamburger-buns',
    pattern: /\b(hamburger|burger|hot dog|brioche) buns?\b/i,
    replacement: 'gluten-free buns',
  },
  {
    id: 'english-muffins',
    pattern: /\benglish muffins?\b/i,
    replacement: 'gluten-free English muffins',
  },
  {
    id: 'bagels',
    pattern: /\bbagels?\b/i,
    replacement: 'gluten-free bagels',
  },
  {
    id: 'croutons',
    pattern: /\bcroutons?\b/i,
    replacement: 'gluten-free croutons',
  },
  {
    id: 'graham-crackers',
    pattern: /\bgraham crackers?( crumbs?)?\b/i,
    replacement: 'gluten-free graham crackers',
  },
  {
    id: 'crackers',
    pattern: /\bcrackers?\b/i,
    replacement: 'gluten-free crackers',
  },
  {
    id: 'pie-crust',
    pattern: /\b(pie|pastry) crust\b/i,
    replacement: 'gluten-free pie crust',
  },
  {
    id: 'pizza-dough',
    pattern: /\bpizza (dough|crust)\b/i,
    replacement: 'gluten-free pizza dough',
  },
  {
    id: 'puff-pastry',
    pattern: /\bpuff pastry\b/i,
    replacement: 'gluten-free puff pastry',
  },
  {
    id: 'bread',
    pattern:
      /\b((whole wheat|white|sandwich|sliced|sourdough|french|italian|crusty|rye) )?bread\b|\bbaguette\b|\bciabatta\b/i,
    replacement: 'gluten-free bread',
  },

  // Grains & Oats
  {
    id: 'couscous',
    pattern: /\b(pearl |israeli )?couscous\b/i,
    replacement: 'quinoa or millet',
  },
  {
    id: 'barley',
    pattern: /\b(pearl )?barley\b/i,
    replacement: 'brown rice or sorghum',
  },
  {
    id: 'farro',
    pattern: /\bfarro\b/i,
    replacement: 'brown rice or quinoa',
  },
  {
    id: 'bulgur',
    pattern: /\bbulgur( wheat)?\b/i,
    replacement: 'quinoa or buckwheat groats',
  },
  {
    id: 'spelt',
    pattern: /\bspelt\b/i,
    replacement: 'quinoa',
  },
  {
    id: 'wheat-berries',
    pattern: /\bwheat berries\b/i,
    replacement: 'brown rice or sorghum',
  },
  {
    id: 'rolled-oats',
    pattern: /\b(old[- ]fashioned|rolled) oats\b/i,
    replacement: 'certified gluten-free rolled oats',
  },
  {
    id: 'quick-oats',
    pattern: /\b(quick|instant) oats\b/i,
    replacement: 'certified gluten-free quick oats',
  },
  {
    id: 'steel-cut-oats',
    pattern: /\bsteel[- ]cut oats\b/i,
    replacement: 'certified gluten-free steel-cut oats',
  },
  {
    id: 'oats',
    pattern: /\boats\b/i,
    replacement: 'certified gluten-free oats',
  },

  // Beer, Soups, & Seitan
  {
    id: 'beer',
    pattern: /\b(wheat )?(beer|ale|lager|stout|ipa|pilsner)\b/i,
    replacement: 'gluten-free beer or broth',
  },
  {
    id: 'seitan',
    pattern: /\bseitan\b/i,
    replacement: 'extra-firm tofu or certified GF tempeh',
  },
  {
    id: 'cream-of-mushroom',
    pattern: /\bcream of mushroom soup\b/i,
    replacement: 'gluten-free cream of mushroom soup',
  },
  {
    id: 'cream-of-chicken',
    pattern: /\bcream of chicken soup\b/i,
    replacement: 'gluten-free cream of chicken soup',
  },

  // Bare flour fallback (lowest priority)
  {
    id: 'generic-flour',
    pattern: /\bflour\b/i,
    replacement: '1:1 gluten-free baking flour',
  },
];

const STEP_SAFE_PREFIX_RE =
  /(gluten[- ]?free|gf|certified|almond|coconut|rice|corn|buckwheat|chickpea|garbanzo|tapioca|cassava|potato|arrowroot|sorghum|teff|millet|quinoa|1:1)\s+$/i;

function isAlreadyGlutenFreeLine(text: string): boolean {
  return ALREADY_GF_MARKERS.some((marker) => marker.test(text));
}

function findUnsafeStepMatches(stepText: string, pattern: RegExp): string[] {
  const globalPattern = new RegExp(
    pattern.source,
    pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`,
  );

  const matches: string[] = [];
  for (const match of stepText.matchAll(globalPattern)) {
    const matched = match[0];
    const offset = match.index;
    if (typeof offset === 'number') {
      const prefix = stepText.slice(Math.max(0, offset - 32), offset);
      if (STEP_SAFE_PREFIX_RE.test(prefix)) {
        continue;
      }
      const suffix = stepText.slice(
        offset + matched.length,
        offset + matched.length + 24,
      );
      if (/^\s*\(?(gluten[- ]?free|gf)\b/i.test(suffix)) {
        continue;
      }
    }
    matches.push(matched);
  }
  return matches;
}

function appendGlutenFreeTag(tags: string[]): string[] {
  const hasGfTag = tags.some((tag) => {
    const normalized = tag.trim().toLowerCase();
    return (
      normalized === 'gluten-free' ||
      normalized === 'gluten free' ||
      normalized === 'gf'
    );
  });
  return hasGfTag ? [...tags] : [...tags, 'gluten-free'];
}

export function hasGlutenFreeAdaptation(recipe: {
  ingredients: Ingredient[];
  steps: RecipeStep[];
}): boolean {
  const hasIngredientGf = recipe.ingredients.some((ing) =>
    Boolean(
      ing.gfReplacement?.trim() ||
        ing.gfQuantity != null ||
        ing.gfUnit?.trim() ||
        ing.gfNotes?.trim() ||
        ing.isGfAddition,
    ),
  );
  if (hasIngredientGf) return true;
  return recipe.steps.some((step) => Boolean(step.gfNote?.trim()));
}

export function getEffectiveIngredients(
  ingredients: Ingredient[],
  view: 'gf' | 'original',
): Ingredient[] {
  if (view === 'original') {
    return ingredients
      .filter((ing) => !ing.isGfAddition)
      .map((ing) => ({
        id: ing.id,
        quantity: ing.quantity,
        unit: ing.unit,
        name: ing.name,
        notes: ing.notes,
        aisle: ing.aisle,
      }));
  }

  return ingredients.map((ing) => ({
    ...ing,
    name: ing.gfReplacement?.trim() || ing.name,
    quantity: ing.gfQuantity ?? ing.quantity,
    unit: ing.gfUnit?.trim() ? ing.gfUnit : ing.unit,
    notes: ing.gfNotes?.trim() ? ing.gfNotes : ing.notes,
  }));
}

export function clearGlutenFreeAdaptation(input: {
  ingredients: Ingredient[];
  steps: RecipeStep[];
  tags: string[];
}): {
  ingredients: Ingredient[];
  steps: RecipeStep[];
  tags: string[];
} {
  const ingredients: Ingredient[] = input.ingredients
    .filter((ing) => !ing.isGfAddition)
    .map((ing) => ({
      id: ing.id,
      quantity: ing.quantity,
      unit: ing.unit,
      name: ing.name,
      notes: ing.notes,
      aisle: ing.aisle,
    }));

  const steps: RecipeStep[] = input.steps.map((step) => ({
    id: step.id,
    order: step.order,
    text: step.text,
  }));

  const tags = input.tags.filter((tag) => {
    const normalized = tag.trim().toLowerCase();
    return (
      normalized !== 'gluten-free' &&
      normalized !== 'gluten free' &&
      normalized !== 'gf'
    );
  });

  return { ingredients, steps, tags };
}

export function convertRecipeToGlutenFree(input: {
  ingredients: Ingredient[];
  steps: RecipeStep[];
  tags: string[];
}): GlutenFreeConversionResult {
  const changes: GlutenFreeChange[] = [];
  const appliedRules: Array<{ rule: GlutenFreeRule; matchedText: string }> = [];
  let hasUnchangedGfFlour = false;

  const nextIngredients: Ingredient[] = input.ingredients.map((ing) => {
    if (ing.isGfAddition) {
      return { ...ing };
    }

    const combinedLine = `${ing.name}${ing.notes ? ` ${ing.notes}` : ''}`.trim();
    if (!ing.name.trim()) {
      return { ...ing };
    }

    if (ing.gfReplacement?.trim()) {
      return { ...ing };
    }

    if (isAlreadyGlutenFreeLine(combinedLine)) {
      if (/\bflour\b/i.test(combinedLine)) {
        hasUnchangedGfFlour = true;
      }
      return { ...ing };
    }

    for (const rule of GLUTEN_FREE_RULES) {
      const match = rule.pattern.exec(ing.name);
      if (match) {
        const matchedText = match[0];
        const nextName = ing.name.replace(rule.pattern, rule.replacement);
        changes.push({
          original: ing.name,
          replacement: nextName,
        });
        appliedRules.push({ rule, matchedText });
        return {
          ...ing,
          gfReplacement: nextName,
        };
      }
    }

    return { ...ing };
  });

  if (changes.length === 0) {
    return {
      ingredients: nextIngredients,
      steps: input.steps.map((step) => ({ ...step })),
      tags: [...input.tags],
      changes: [],
      alreadyGlutenFree: true,
    };
  }

  const nextSteps: RecipeStep[] = input.steps.map((step) => {
    const swapClauses: string[] = [];
    const seenReplacements = new Set<string>();

    for (const { rule } of appliedRules) {
      const stepRepl = rule.stepReplacement ?? rule.replacement;
      // Avoid matching generic "flour" in steps if the recipe also uses a kept GF flour like almond flour
      const effectivePattern =
        rule.stepPattern && !hasUnchangedGfFlour ? rule.stepPattern : rule.pattern;
      const matches = findUnsafeStepMatches(step.text, effectivePattern);
      if (matches.length > 0) {
        const key = stepRepl.toLowerCase();
        if (!seenReplacements.has(key)) {
          seenReplacements.add(key);
          const matchedLabel = matches[0]!.toLowerCase();
          swapClauses.push(`${stepRepl} instead of ${matchedLabel}`);
        }
      }
    }

    if (swapClauses.length === 0) {
      return { ...step };
    }

    const generatedNote = `Use ${swapClauses.join('; ')}.`;
    const existingNote = step.gfNote?.trim();
    const combinedNote = existingNote
      ? existingNote.toLowerCase().includes(generatedNote.toLowerCase())
        ? existingNote
        : `${existingNote} ${generatedNote}`
      : generatedNote;

    return {
      ...step,
      gfNote: combinedNote.slice(0, 1000),
    };
  });

  return {
    ingredients: nextIngredients,
    steps: nextSteps,
    tags: appendGlutenFreeTag(input.tags),
    changes,
    alreadyGlutenFree: false,
  };
}
