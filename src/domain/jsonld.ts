import type { AisleCategory, Ingredient, MealCategory, RecipeStep } from './types';

export interface ExtractedRecipeDraft {
  title: string;
  servings: number;
  prepMinutes: number | null;
  cookMinutes: number | null;
  ingredients: Ingredient[];
  steps: RecipeStep[];
  tags: string[];
  mealCategory?: MealCategory | null;
  notes: string | null;
  remoteImageUrl: string | null;
}

const UNICODE_FRACTIONS: Record<string, string> = {
  '¼': '1/4',
  '½': '1/2',
  '¾': '3/4',
  '⅐': '1/7',
  '⅑': '1/9',
  '⅒': '1/10',
  '⅓': '1/3',
  '⅔': '2/3',
  '⅕': '1/5',
  '⅖': '2/5',
  '⅗': '3/5',
  '⅘': '4/5',
  '⅙': '1/6',
  '⅚': '5/6',
  '⅛': '1/8',
  '⅜': '3/8',
  '⅝': '5/8',
  '⅞': '7/8',
};

const UNIT_ALIASES: Record<string, string> = {
  tsp: 'tsp',
  'tsp.': 'tsp',
  teaspoon: 'tsp',
  teaspoons: 'tsp',
  tbsp: 'tbsp',
  'tbsp.': 'tbsp',
  tbs: 'tbsp',
  tablespoon: 'tbsp',
  tablespoons: 'tbsp',
  cup: 'cup',
  cups: 'cup',
  c: 'cup',
  'c.': 'cup',
  oz: 'oz',
  'oz.': 'oz',
  ounce: 'oz',
  ounces: 'oz',
  'fl oz': 'fl oz',
  'fl. oz.': 'fl oz',
  lb: 'lb',
  'lb.': 'lb',
  lbs: 'lb',
  pound: 'lb',
  pounds: 'lb',
  g: 'g',
  gram: 'g',
  grams: 'g',
  kg: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  ml: 'ml',
  milliliter: 'ml',
  milliliters: 'ml',
  l: 'L',
  liter: 'L',
  liters: 'L',
  litre: 'L',
  litres: 'L',
  pt: 'pt',
  pint: 'pt',
  pints: 'pt',
  qt: 'qt',
  quart: 'qt',
  quarts: 'qt',
  clove: 'clove',
  cloves: 'clove',
  can: 'can',
  cans: 'can',
  bunch: 'bunch',
  bunches: 'bunch',
  slice: 'slice',
  slices: 'slice',
  pinch: 'pinch',
  pinches: 'pinch',
  dash: 'dash',
  sprig: 'sprig',
  sprigs: 'sprig',
  stalk: 'stalk',
  stalks: 'stalk',
  head: 'head',
  heads: 'head',
  package: 'package',
  packages: 'package',
  pkg: 'package',
  stick: 'stick',
  sticks: 'stick',
};

export function guessAisle(ingredientName: string): AisleCategory {
  const lower = ingredientName.toLowerCase();

  // Frozen items before Dairy so "ice cream" does not match "cream"
  if (/\b(frozen|ice cream|sorbet|gelato)\b/.test(lower)) {
    return 'Frozen';
  }

  // Spices before Produce/Meat so "ground cumin", "ground cinnamon", "ground black pepper", and "garlic powder" map to Spices
  if (
    /\b(allspice|bay leaf|black pepper|white pepper|cardamom|cayenne|chili powder|cinnamon|cloves?|coriander|cumin|curry powder|garam masala|garlic powder|ground ginger|italian seasoning|nutmeg|onion powder|oregano|paprika|red pepper flakes|salt|turmeric|vanilla)\b/.test(
      lower,
    )
  ) {
    return 'Spices';
  }

  // Compound pantry items before Produce/Dairy so "apple cider vinegar" and "peanut/almond butter" map to Pantry & Dry Goods
  if (
    /\b(apple cider vinegar|peanut butter|almond butter|cashew butter|nut butter|sunflower butter|cocoa butter|tomato paste|tomato sauce|marinara|coconut milk|almond milk|oat milk|soy milk|olive oil|avocado oil|sesame oil|vegetable oil|canola oil|cornstarch|cornmeal|lemon juice|lime juice|orange juice|chicken broth|beef broth|vegetable broth|chicken stock|beef stock|vegetable stock)\b/.test(
      lower,
    )
  ) {
    return 'Pantry & Dry Goods';
  }

  if (
    /\b(bacon|beef|chicken|cod|duck|ground (?:beef|turkey|chicken|pork|lamb|veal|meat|sausage)|ham|lamb|pork|prosciutto|salmon|sausage|shrimp|steak|tilapia|tuna|turkey|veal)\b/.test(
      lower,
    )
  ) {
    return 'Meat & Seafood';
  }

  if (
    /\b(butter|buttermilk|cheddar|cheese|cream|egg|eggs|feta|ghee|half-and-half|milk|mozzarella|parmesan|ricotta|sour cream|yogurt)\b/.test(
      lower,
    )
  ) {
    return 'Dairy & Eggs';
  }

  if (
    /\b(apple|avocado|banana|basil|bell pepper|berry|broccoli|cabbage|carrot|celery|cilantro|corn|cucumber|garlic|ginger|herb|jalapeno|kale|lemon|lettuce|lime|mint|mushroom|onion|orange|parsley|peach|pear|pepper|potato|rosemary|scallion|shallot|spinach|strawberry|thyme|tomato|zucchini)\b/.test(
      lower,
    )
  ) {
    return 'Produce';
  }

  if (
    /\b(bagel|baguette|bread|brioche|bun|ciabatta|croissant|naan|pita|roll|sourdough|tortilla)\b/.test(
      lower,
    )
  ) {
    return 'Bakery';
  }

  if (
    /\b(baking powder|baking soda|beans|broth|canned|chickpea|chocolate|cocoa|flour|honey|lentil|maple syrup|mustard|noodle|oats|oil|pasta|quinoa|rice|sauce|soy sauce|stock|sugar|vinegar|yeast)\b/.test(
      lower,
    )
  ) {
    return 'Pantry & Dry Goods';
  }

  if (/\b(peas)\b/.test(lower)) {
    return 'Frozen';
  }

  return 'Other';
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (match, num: string) => {
      const code = Number.parseInt(num, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    })
    .replace(/&#x([0-9a-f]+);/gi, (match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    })
    .replace(/&amp;/gi, '&');
}

/**
 * Parses ISO-8601 duration strings such as PT15M, PT1H30M, PT1.5H, P0DT1H15M, PT45S.
 */
export function parseIsoDurationMinutes(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.round(value);
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toUpperCase();
  if (!trimmed) return null;

  const isoMatch = trimmed.match(
    /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/,
  );
  if (isoMatch) {
    const days = Number(isoMatch[1] || 0);
    const hours = Number(isoMatch[2] || 0);
    const mins = Number(isoMatch[3] || 0);
    const secs = Number(isoMatch[4] || 0);
    const total = Math.round(days * 1440 + hours * 60 + mins + secs / 60);
    return total > 0 ? total : null;
  }

  // Fallback for plain text like "25 minutes" or "1 hr 10 min"
  let total = 0;
  const hrMatch = trimmed.match(/(\d+(?:\.\d+)?)\s*(?:HR|HRS|HOUR|HOURS|H)\b/);
  const minMatch = trimmed.match(/(\d+(?:\.\d+)?)\s*(?:MIN|MINS|MINUTE|MINUTES|M)\b/);
  if (hrMatch) total += Number(hrMatch[1]) * 60;
  if (minMatch) total += Number(minMatch[1]);
  if (total > 0) return Math.round(total);

  return null;
}

function parseFractionToken(token: string): number | null {
  const cleaned = token.trim();
  if (!cleaned) return null;
  if (/^\d+\/\d+$/.test(cleaned)) {
    const [n, d] = cleaned.split('/').map(Number);
    if (n !== undefined && d !== undefined && d > 0) return n / d;
    return null;
  }
  const num = Number(cleaned);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function normalizeFractions(text: string): string {
  let result = text;
  for (const [glyph, ascii] of Object.entries(UNICODE_FRACTIONS)) {
    result = result.replaceAll(glyph, ` ${ascii} `);
  }
  return result.replace(/\s+/g, ' ').trim();
}

function isFullyWrappedInParens(text: string): boolean {
  if (!text.startsWith('(') || !text.endsWith(')')) return false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0 && i < text.length - 1) {
        return false;
      }
    }
  }
  return depth === 0;
}

function unwrapOuterParens(text: string): string {
  let current = text.trim();
  while (isFullyWrappedInParens(current)) {
    current = current.slice(1, -1).trim();
  }
  return current;
}

/**
 * Extracts inline, trailing, and nested parenthetical remarks from an ingredient name
 * and merges them cleanly into `notes`, collapsing redundant outer double parentheses.
 */
export function splitParentheticalNotes(
  rawName: string,
  existingNotes: string | null = null,
): { name: string; notes: string | null } {
  const input = rawName.trim();
  const baseNotes = existingNotes?.trim() || null;
  if (!input || !input.includes('(')) {
    return { name: input, notes: baseNotes };
  }

  const nameParts: string[] = [];
  const extractedNotes: string[] = [];

  let i = 0;
  while (i < input.length) {
    if (input[i] === '(') {
      let depth = 1;
      let j = i + 1;
      while (j < input.length && depth > 0) {
        if (input[j] === '(') depth += 1;
        else if (input[j] === ')') depth -= 1;
        j += 1;
      }
      if (depth === 0) {
        const inner = unwrapOuterParens(input.slice(i + 1, j - 1));
        if (inner) {
          extractedNotes.push(inner);
        }
        i = j;
        continue;
      }
      // Unclosed parenthesis: keep remainder as part of the name
      nameParts.push(input.slice(i));
      break;
    }
    nameParts.push(input[i] ?? '');
    i += 1;
  }

  const cleanedName = nameParts
    .join('')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,;:])/g, '$1')
    .replace(/^[,;:\s-]+|[,;:\s-]+$/g, '')
    .trim();

  if (!cleanedName) {
    const unwrapped = unwrapOuterParens(input);
    return {
      name: unwrapped || input,
      notes: baseNotes,
    };
  }

  const noteSegments: string[] = [];
  const seen = new Set<string>();
  const addNote = (seg: string) => {
    const trimmed = seg.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      noteSegments.push(trimmed);
    }
  };

  if (baseNotes) {
    for (const part of baseNotes.split(/\s*;\s*/)) {
      addNote(part);
    }
  }
  for (const seg of extractedNotes) {
    addNote(seg);
  }

  return {
    name: cleanedName,
    notes: noteSegments.length > 0 ? noteSegments.join('; ') : null,
  };
}

export function parseIngredientLine(rawLine: string, index = 0): Ingredient {
  const decoded = decodeHtmlEntities(rawLine).replace(/\s+/g, ' ').trim();
  const normalized = normalizeFractions(decoded);

  let rest = normalized;
  let quantity: number | null = null;

  // Match leading mixed number ("1 1/2"), fraction ("3/4"), range ("2-3"), or decimal ("1.5")
  const qtyMatch = rest.match(
    /^(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?(?:\s*(?:-|–|to)\s*\d+(?:\.\d+)?)?)\b/i,
  );
  if (qtyMatch && qtyMatch[1]) {
    const rawQty = qtyMatch[1].trim();
    if (/^\d+\s+\d+\/\d+$/.test(rawQty)) {
      const [wholeStr, fracStr] = rawQty.split(/\s+/);
      const whole = Number(wholeStr);
      const frac = parseFractionToken(fracStr || '');
      if (Number.isFinite(whole) && frac !== null) {
        quantity = Number((whole + frac).toFixed(4));
      }
    } else if (/(?:-|–|\bto\b)/i.test(rawQty)) {
      const parts = rawQty.split(/\s*(?:-|–|\bto\b)\s*/i);
      const first = parseFractionToken(parts[0] || '');
      if (first !== null) quantity = Number(first.toFixed(4));
    } else {
      const val = parseFractionToken(rawQty);
      if (val !== null) quantity = Number(val.toFixed(4));
    }
    rest = rest.slice(qtyMatch[0].length).trim();
  }

  // Strip leading parenthetical like "(14 oz)" into notes if present before unit
  let notes: string | null = null;
  const leadingParen = rest.match(/^\(([^)]+)\)\s*/);
  if (leadingParen && leadingParen[1]) {
    notes = leadingParen[1].trim();
    rest = rest.slice(leadingParen[0].length).trim();
  }

  // Match unit (using whitespace/end boundary so dotted units like "tsp." and "fl. oz." match)
  let unit: string | null = null;
  const twoWordUnit = rest.match(/^(fl\.?\s*oz\.?)(?=\s|$)\s*/i);
  if (twoWordUnit) {
    unit = 'fl oz';
    rest = rest.slice(twoWordUnit[0].length).trim();
  } else {
    const firstWordMatch = rest.match(/^([a-zA-Z]+\.?)(?=\s|$)\s*/);
    if (firstWordMatch && firstWordMatch[1]) {
      const candidate = firstWordMatch[1].toLowerCase();
      const mapped = UNIT_ALIASES[candidate];
      if (mapped && rest.length > firstWordMatch[0].length) {
        unit = mapped;
        rest = rest.slice(firstWordMatch[0].length).trim();
      }
    }
  }

  // Remove leading "of " after unit
  rest = rest.replace(/^of\s+/i, '').trim();

  // Extract inline/trailing/nested parenthetical remarks into notes before comma splitting
  const parenSplit = splitParentheticalNotes(rest, notes);
  rest = parenSplit.name;
  notes = parenSplit.notes;

  // Split comma notes (e.g., "yellow onion, finely diced")
  const commaIdx = rest.indexOf(',');
  if (commaIdx > 0) {
    const afterComma = rest.slice(commaIdx + 1).trim();
    rest = rest.slice(0, commaIdx).trim();
    if (afterComma) {
      notes = notes ? `${notes}; ${afterComma}` : afterComma;
    }
  }

  const name = rest || decoded || 'Ingredient';

  return {
    id: `ing-${index + 1}`,
    quantity,
    unit,
    name,
    notes,
    aisle: guessAisle(name),
  };
}

function isRecipeType(typeVal: unknown): boolean {
  if (typeof typeVal === 'string') {
    return typeVal === 'Recipe' || typeVal.endsWith('/Recipe');
  }
  if (Array.isArray(typeVal)) {
    return typeVal.some((t) => isRecipeType(t));
  }
  return false;
}

function findRecipeNode(node: unknown): Record<string, unknown> | null {
  if (!node || typeof node !== 'object') return null;

  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findRecipeNode(item);
      if (found) return found;
    }
    return null;
  }

  const record = node as Record<string, unknown>;
  if (isRecipeType(record['@type'])) {
    return record;
  }

  if (Array.isArray(record['@graph'])) {
    const found = findRecipeNode(record['@graph']);
    if (found) return found;
  }

  for (const val of Object.values(record)) {
    if (val && typeof val === 'object') {
      const found = findRecipeNode(val);
      if (found) return found;
    }
  }

  return null;
}

function extractImageUrl(imageField: unknown): string | null {
  if (typeof imageField === 'string' && imageField.startsWith('http')) {
    return imageField;
  }
  if (Array.isArray(imageField)) {
    for (const item of imageField) {
      const found = extractImageUrl(item);
      if (found) return found;
    }
  }
  if (imageField && typeof imageField === 'object') {
    const obj = imageField as Record<string, unknown>;
    if (typeof obj.url === 'string' && obj.url.startsWith('http')) {
      return obj.url;
    }
  }
  return null;
}

function extractServings(yieldField: unknown): number {
  const candidates = Array.isArray(yieldField) ? yieldField : [yieldField];
  for (const item of candidates) {
    if (typeof item === 'number' && Number.isFinite(item) && item > 0) {
      return item;
    }
    if (typeof item === 'string') {
      const match = item.match(/\d+(?:\.\d+)?/);
      if (match) {
        const val = Number(match[0]);
        if (Number.isFinite(val) && val > 0 && val <= 100) return val;
      }
    }
  }
  return 4;
}

function extractSteps(instructionsField: unknown): RecipeStep[] {
  const texts: string[] = [];

  function walk(node: unknown): void {
    if (!node) return;
    if (typeof node === 'string') {
      const parts = decodeHtmlEntities(node)
        .replace(/<[^>]+>/g, ' ')
        .split(/\n+/)
        .map((s) => s.replace(/\s+/g, ' ').trim())
        .filter((s) => s.length > 2);
      texts.push(...parts);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (typeof node === 'object') {
      const obj = node as Record<string, unknown>;
      if (Array.isArray(obj.itemListElement)) {
        walk(obj.itemListElement);
        return;
      }
      if (typeof obj.text === 'string') {
        walk(obj.text);
        return;
      }
      if (typeof obj.name === 'string' && !obj.itemListElement) {
        walk(obj.name);
      }
    }
  }

  walk(instructionsField);

  return texts.map((text, idx) => ({
    id: `step-${idx + 1}`,
    order: idx + 1,
    text,
  }));
}

function extractTags(recipe: Record<string, unknown>): string[] {
  const set = new Set<string>();
  const fields = [recipe.recipeCategory, recipe.recipeCuisine, recipe.keywords];
  for (const field of fields) {
    if (typeof field === 'string') {
      for (const part of field.split(',')) {
        const cleaned = decodeHtmlEntities(part).trim();
        if (cleaned && cleaned.length <= 40) set.add(cleaned);
      }
    } else if (Array.isArray(field)) {
      for (const item of field) {
        if (typeof item === 'string') {
          const cleaned = decodeHtmlEntities(item).trim();
          if (cleaned && cleaned.length <= 40) set.add(cleaned);
        }
      }
    }
  }
  return Array.from(set).slice(0, 8);
}

function extractMealCategory(categoryField: unknown): MealCategory | null {
  const values: string[] = [];
  if (typeof categoryField === 'string') {
    for (const part of categoryField.split(',')) {
      const cleaned = decodeHtmlEntities(part).trim().toLowerCase();
      if (cleaned) values.push(cleaned);
    }
  } else if (Array.isArray(categoryField)) {
    for (const item of categoryField) {
      if (typeof item === 'string') {
        const cleaned = decodeHtmlEntities(item).trim().toLowerCase();
        if (cleaned) values.push(cleaned);
      }
    }
  }

  for (const val of values) {
    if (/\b(dessert|desserts|sweets?|pastry|pastries|baking|cake|cookie)\b/.test(val)) {
      return 'dessert';
    }
    if (/\b(breakfast|brunch|morning)\b/.test(val)) {
      return 'breakfast';
    }
    if (/\b(lunch|sandwich|sandwiches|salad|salads|soup|soups)\b/.test(val)) {
      return 'lunch';
    }
    if (/\b(dinner|main course|main dish|main|entree|entrée|supper)\b/.test(val)) {
      return 'dinner';
    }
  }

  return null;
}

/**
 * Deterministically extracts a schema.org/Recipe from raw HTML JSON-LD blocks.
 * Returns null if no valid Recipe JSON-LD with ingredients and steps is found.
 */
export function extractRecipeFromJsonLd(html: string): ExtractedRecipeDraft | null {
  const scriptRegex =
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

  let match: RegExpExecArray | null;
  while ((match = scriptRegex.exec(html)) !== null) {
    const rawJson = match[1]?.trim();
    if (!rawJson) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      continue;
    }

    const recipeNode = findRecipeNode(parsed);
    if (!recipeNode) continue;

    const rawTitle =
      typeof recipeNode.name === 'string'
        ? decodeHtmlEntities(recipeNode.name).trim()
        : '';
    const rawIngredients = Array.isArray(recipeNode.recipeIngredient)
      ? recipeNode.recipeIngredient.filter((x): x is string => typeof x === 'string')
      : [];
    const steps = extractSteps(recipeNode.recipeInstructions);

    if (!rawTitle || rawIngredients.length === 0 || steps.length === 0) {
      continue;
    }

    const ingredients = rawIngredients
      .map((line, i) => parseIngredientLine(line, i))
      .filter((ing) => ing.name.length > 0);

    if (ingredients.length === 0) continue;

    return {
      title: rawTitle.slice(0, 255),
      servings: extractServings(recipeNode.recipeYield),
      prepMinutes: parseIsoDurationMinutes(recipeNode.prepTime),
      cookMinutes: parseIsoDurationMinutes(recipeNode.cookTime),
      ingredients,
      steps,
      tags: extractTags(recipeNode),
      mealCategory: extractMealCategory(recipeNode.recipeCategory),
      notes:
        typeof recipeNode.description === 'string'
          ? decodeHtmlEntities(recipeNode.description).trim().slice(0, 500) || null
          : null,
      remoteImageUrl: extractImageUrl(recipeNode.image),
    };
  }

  return null;
}

/**
 * Strips scripts, styles, navigation, footers, and HTML tags to produce compact text
 * suitable for local Ollama recipe extraction.
 */
export function stripHtmlToText(html: string): string {
  const withoutBoilerplate = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<aside[\s\S]*?<\/aside>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<\/(p|div|li|h1|h2|h3|h4|br|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  return decodeHtmlEntities(withoutBoilerplate)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
