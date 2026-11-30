import type { MealCategory } from './types';

export const NEW_FOLDER_DAYS = 14;
const NEW_FOLDER_WINDOW_MS = NEW_FOLDER_DAYS * 24 * 60 * 60 * 1000;

export const SYSTEM_FOLDERS = [
  { slug: 'breakfast', name: 'Breakfast', sortOrder: 1 },
  { slug: 'lunch', name: 'Lunch', sortOrder: 2 },
  { slug: 'dinner', name: 'Dinner', sortOrder: 3 },
  { slug: 'dessert', name: 'Dessert', sortOrder: 4 },
] as const;

export type SystemFolderSlug = (typeof SYSTEM_FOLDERS)[number]['slug'];

const SYSTEM_SLUG_ORDER: readonly SystemFolderSlug[] = SYSTEM_FOLDERS.map(
  (f) => f.slug,
);

export function slugifyFolderName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function isRecipeNew(
  createdAt: string | Date,
  now: Date = new Date(),
): boolean {
  const created =
    createdAt instanceof Date ? createdAt : new Date(createdAt);
  const createdMs = created.getTime();
  if (!Number.isFinite(createdMs)) return false;
  return createdMs >= now.getTime() - NEW_FOLDER_WINDOW_MS;
}

export interface AutoFolderInput {
  title?: string | null;
  tags?: string[] | null;
  mealCategory?: MealCategory | string | null;
  ingredients?: Array<{ name: string } | string> | null;
}

const BREAKFAST_REGEX =
  /\b(breakfast|pancakes?|waffles?|omelette?s?|frittatas?|french toast|oatmeal|granola|smoothie bowls?|eggs? benedict|shakshuka|hash\s?browns?|cinnamon rolls?|scrambled eggs?|poached eggs?|crepes?|bagels?|porridge|overnight oats|chia pudding|avocado toast|quiche|muffins?|scones?|huevos rancheros|strata|dutch baby)\b/i;

const BRUNCH_REGEX = /\bbrunch\b/i;

const DESSERT_REGEX =
  /\b(desserts?|cupcakes?|cookies?|brownies?|cheesecakes?|mousse|tiramisu|ice cream|gelato|sorbet|fudge|cobbler|crumble|macarons?|donuts?|doughnuts?|pastries|pastry|truffles?|shortbread|blondies?|meringue|baklava|flan|panna cotta|churros?|frosting|buttercream|sweets?|tarts?|pies?|cakes?|pudding|custard|parfait|sundae|biscotti|cannoli|eclairs?|profiteroles?|souffle|soufflé|galette)\b/i;

const SAVORY_PIE_OR_CAKE_REGEX =
  /\b(pot pie|shepherd'?s pie|cottage pie|meat pie|chicken pie|savory pie|crab cakes?|fish cakes?|salmon cakes?|rice cakes?|potato cakes?|latkes?|scallion pancakes?|kimchi pancakes?|sweet potato|sweet chili|sweet and sour|sweet & sour|sweet corn|sweet onion|sweet pepper)\b/i;

const LUNCH_REGEX =
  /\b(lunch|sandwiches?|wraps?|paninis?|salads?|soups?|chowders?|bisques?|quesadillas?|grain bowls?|burrito bowls?|poke bowls?|blt|grilled cheese|club sandwich|hoagie|gyros?|falafel|bento|gazpacho|sliders?|flatbreads?|pita|melts?)\b/i;

const DINNER_REGEX =
  /\b(dinner|main course|main dish|entrees?|entrées?|supper|roasts?|steaks?|lasagna|casseroles?|curries|curry|stir[- ]?fry|pasta|risotto|tacos?|enchiladas?|fajitas?|chili|stews?|braised?|bolognese|alfredo|meatballs?|meatloaf|pot roast|sheet pan|burgers?|pizza|paella|ramen|pho|pad thai|teriyaki|tikka masala|stroganoff|goulash|pot pie|shepherd'?s pie|salmon|roast chicken|baked chicken|grilled chicken|pork chops?|ribs|brisket|gnocchi|ravioli|mac and cheese|jambalaya|gumbo|schnitzel|katsu|biryani|tagine)\b/i;

const DESSERT_INGREDIENT_REGEX =
  /\b(chocolate chips?|cocoa powder|powdered sugar|confectioners'? sugar|icing sugar|vanilla extract|brown sugar|granulated sugar|sprinkles|marshmallows?|graham crackers?|pie crust|caramel|frosting|whipped cream|sweetened condensed milk)\b/i;

const SAVORY_PROTEIN_REGEX =
  /\b(chicken|beef|pork|steak|salmon|shrimp|turkey|lamb|sausage|ground beef|ground turkey|cod|tilapia|tuna|tofu|bacon|prosciutto|garlic|onion|broth|soy sauce|tomato sauce)\b/i;

function normalizeMealCategory(raw?: string | null): SystemFolderSlug[] {
  if (!raw) return [];
  const lower = raw.trim().toLowerCase();
  if (!lower) return [];
  if (lower === 'brunch') return ['breakfast', 'lunch'];
  if (lower === 'breakfast') return ['breakfast'];
  if (lower === 'lunch') return ['lunch'];
  if (
    lower === 'dinner' ||
    lower === 'main course' ||
    lower === 'main dish' ||
    lower === 'entree' ||
    lower === 'entrée' ||
    lower === 'supper'
  ) {
    return ['dinner'];
  }
  if (
    lower === 'dessert' ||
    lower === 'desserts' ||
    lower === 'sweets' ||
    lower === 'baking'
  ) {
    return ['dessert'];
  }
  return [];
}

/**
 * Deterministically infers default system folder slug(s) for a recipe from its
 * extracted mealCategory, tags, title, and ingredients.
 */
export function inferAutoFolderSlugs(input: AutoFolderInput): SystemFolderSlug[] {
  const matched = new Set<SystemFolderSlug>();

  for (const slug of normalizeMealCategory(input.mealCategory)) {
    matched.add(slug);
  }

  const tagText = (input.tags ?? []).filter(Boolean).join(' ');
  const titleText = (input.title ?? '').trim();
  const combined = `${titleText} ${tagText}`.trim();

  if (combined) {
    if (BRUNCH_REGEX.test(combined)) {
      matched.add('breakfast');
      matched.add('lunch');
    }

    const sanitizedForDessert = combined.replace(SAVORY_PIE_OR_CAKE_REGEX, ' ');
    if (DESSERT_REGEX.test(sanitizedForDessert)) {
      matched.add('dessert');
    }

    if (BREAKFAST_REGEX.test(combined)) {
      // Avoid classifying savory pancakes (e.g. scallion pancakes) as breakfast
      if (!/\b(scallion|kimchi|potato)\s+pancakes?\b/i.test(combined)) {
        matched.add('breakfast');
      }
    }

    if (LUNCH_REGEX.test(combined)) {
      matched.add('lunch');
    }

    if (DINNER_REGEX.test(combined)) {
      matched.add('dinner');
    }
  }

  // Fallback to ingredient cues only when title/tags/category produced no match
  if (matched.size === 0 && input.ingredients && input.ingredients.length > 0) {
    const ingNames = input.ingredients
      .map((item) => (typeof item === 'string' ? item : item.name))
      .filter(Boolean);
    const ingText = ingNames.join(' ');
    const dessertHits = ingNames.filter((n) => DESSERT_INGREDIENT_REGEX.test(n)).length;
    const hasSavory = SAVORY_PROTEIN_REGEX.test(ingText);

    if (dessertHits >= 2 && !hasSavory) {
      matched.add('dessert');
    } else if (hasSavory) {
      matched.add('dinner');
    }
  }

  return SYSTEM_SLUG_ORDER.filter((slug) => matched.has(slug));
}
