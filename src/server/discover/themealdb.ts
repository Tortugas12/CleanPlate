import {
  parseIngredientLine,
  type ExtractedRecipeDraft,
} from '@/domain/jsonld';
import type { Ingredient, RecipeStep } from '@/domain/types';
import type {
  DiscoverCategorySlug,
  DiscoverResultItem,
  DiscoverSection,
} from './search';

export const THEMEALDB_BASE_URL = 'https://www.themealdb.com/api/json/v1/1';
const THEMEALDB_TIMEOUT_MS = 8000;
const RECOMMENDATIONS_TTL_MS = 30 * 60 * 1000;
const RECOMMENDATIONS_STALE_TTL_MS = 24 * 60 * 60 * 1000;

export interface TheMealDbRawMeal {
  idMeal?: unknown;
  strMeal?: unknown;
  strCategory?: unknown;
  strArea?: unknown;
  strInstructions?: unknown;
  strMealThumb?: unknown;
  strTags?: unknown;
  strSource?: unknown;
  [key: string]: unknown;
}

export interface TheMealDbExtractedRecipe {
  sourceUrl: string;
  recipe: ExtractedRecipeDraft;
}

export const THEMEALDB_RECOMMENDATION_SHELVES: Array<{
  id: DiscoverCategorySlug;
  title: string;
  query: string;
  categories: string[];
}> = [
  {
    id: 'weeknight-dinners',
    title: 'Weeknight & Quick Meals',
    query: 'quick easy weeknight dinner recipe',
    categories: ['Chicken', 'Seafood'],
  },
  {
    id: 'vegetarian',
    title: 'Plant-Forward & Allergy-Friendly',
    query: 'easy vegetarian dinner recipe',
    categories: ['Vegetarian'],
  },
  {
    id: 'dessert',
    title: 'Easy Desserts',
    query: 'easy homemade dessert recipe',
    categories: ['Dessert'],
  },
  {
    id: 'quick-meals',
    title: 'Light & Everyday',
    query: 'quick 20 minute meal recipe',
    categories: ['Side', 'Breakfast'],
  },
];

const CATEGORY_KEYWORD_MAP: Array<[RegExp, string]> = [
  [/\b(chicken|poultry)\b/i, 'Chicken'],
  [/\b(seafood|fish|salmon|shrimp|prawn|tuna|cod|crab|lobster)\b/i, 'Seafood'],
  [/\b(vegetarian|veggie|meatless)\b/i, 'Vegetarian'],
  [/\b(vegan|plant[- ]based)\b/i, 'Vegan'],
  [/\b(dessert|cake|brownie|cookie|pie|tart|pudding|sweet|chocolate)\b/i, 'Dessert'],
  [/\b(pasta|spaghetti|penne|lasagna|noodle|macaroni)\b/i, 'Pasta'],
  [/\b(breakfast|brunch|pancake|waffle|omelette|oatmeal|eggs?)\b/i, 'Breakfast'],
  [/\b(side|salad|starter|appetizer|soup)\b/i, 'Side'],
  [/\b(beef|steak|burger|brisket|meatball)\b/i, 'Beef'],
  [/\b(pork|bacon|ham|sausage|rib)\b/i, 'Pork'],
  [/\b(lamb)\b/i, 'Lamb'],
  [/\b(goat)\b/i, 'Goat'],
];

const FILLER_WORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'with',
  'for',
  'in',
  'on',
  'of',
  'to',
  'recipe',
  'recipes',
  'easy',
  'quick',
  'fast',
  'simple',
  'best',
  'homemade',
  'popular',
  'favorites',
  'favorite',
  'healthy',
  'clean',
  'weeknight',
  'dinner',
  'dinners',
  'lunch',
  'meal',
  'meals',
  'ideas',
  'gluten',
  'free',
  'dairy',
  'nut',
  'allergy',
  'friendly',
  'high',
  'protein',
  'one',
  'pot',
  'minute',
  'minutes',
  '20',
  '30',
]);

interface RecommendationsCacheEntry {
  sections: DiscoverSection[];
  expiresAt: number;
  staleUntil: number;
}

let recommendationsCache: RecommendationsCacheEntry | null = null;
let recommendationsRefreshInFlight: Promise<DiscoverSection[]> | null = null;

export function resetTheMealDbCacheForTests(): void {
  recommendationsCache = null;
  recommendationsRefreshInFlight = null;
}

export function buildTheMealDbUrl(idMeal: string): string {
  return `https://www.themealdb.com/meal/${idMeal.trim()}`;
}

export function buildTheMealDbPreviewImage(
  strMealThumb: unknown,
): string | undefined {
  if (typeof strMealThumb !== 'string') return undefined;
  const trimmed = strMealThumb.trim();
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    return undefined;
  }
  return trimmed.endsWith('/preview') ? trimmed : `${trimmed}/preview`;
}

function asNonEmptyString(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

export function mapTheMealDbMealToDiscoverItem(
  meal: TheMealDbRawMeal,
  categoryHint?: string,
): DiscoverResultItem | null {
  const idMeal = asNonEmptyString(meal.idMeal);
  const title = asNonEmptyString(meal.strMeal);
  if (!idMeal || !title) return null;

  const url = buildTheMealDbUrl(idMeal);
  const normalizedUrl = `https://themealdb.com/meal/${idMeal}`;

  const area = asNonEmptyString(meal.strArea);
  const category = asNonEmptyString(meal.strCategory) || categoryHint || '';
  const tagList = asNonEmptyString(meal.strTags)
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 3);

  const metaParts = [area, category, ...tagList].filter(Boolean);
  const snippet =
    metaParts.length > 0
      ? `${metaParts.join(' · ')} — Full ingredients & steps ready to import.`
      : 'TheMealDB curated recipe — full ingredients & steps ready to import.';

  const imageUrl = buildTheMealDbPreviewImage(meal.strMealThumb);

  return {
    title,
    url,
    normalizedUrl,
    domain: 'themealdb.com',
    snippet,
    ...(imageUrl ? { imageUrl } : {}),
  };
}

async function fetchTheMealDbMeals(
  pathAndQuery: string,
  fetchFn: typeof fetch,
): Promise<TheMealDbRawMeal[]> {
  const url = `${THEMEALDB_BASE_URL}${pathAndQuery}`;
  const res = await fetchFn(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(THEMEALDB_TIMEOUT_MS),
    cache: 'no-store',
  });

  if (!res.ok) {
    throw new Error(`TheMealDB returned HTTP ${res.status}`);
  }

  const data = (await res.json()) as { meals?: unknown } | null;
  if (!data || !Array.isArray(data.meals)) {
    return [];
  }

  return data.meals.filter(
    (entry): entry is TheMealDbRawMeal =>
      Boolean(entry) && typeof entry === 'object',
  );
}

function dedupeAndMapMeals(
  meals: TheMealDbRawMeal[],
  limit: number,
  categoryHint?: string,
): DiscoverResultItem[] {
  const seen = new Set<string>();
  const items: DiscoverResultItem[] = [];

  for (const meal of meals) {
    const item = mapTheMealDbMealToDiscoverItem(meal, categoryHint);
    if (!item || seen.has(item.normalizedUrl)) continue;
    seen.add(item.normalizedUrl);
    items.push(item);
    if (items.length >= limit) break;
  }

  return items;
}

function extractSearchKeywords(cleanQuery: string): string[] {
  const tokens = cleanQuery
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !FILLER_WORDS.has(t));

  return Array.from(new Set(tokens));
}

function matchCategoryFromQuery(cleanQuery: string): string | null {
  for (const [pattern, category] of CATEGORY_KEYWORD_MAP) {
    if (pattern.test(cleanQuery)) {
      return category;
    }
  }
  return null;
}

export async function searchTheMealDb(
  query: string,
  limit = 12,
  fetchFn: typeof fetch = fetch,
): Promise<DiscoverResultItem[]> {
  const cleanQuery = query
    .replace(/\brecipes?\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleanQuery) return [];

  // 1. Direct name search
  const directMeals = await fetchTheMealDbMeals(
    `/search.php?s=${encodeURIComponent(cleanQuery)}`,
    fetchFn,
  );
  if (directMeals.length > 0) {
    return dedupeAndMapMeals(directMeals, limit);
  }

  const collected: DiscoverResultItem[] = [];
  const seen = new Set<string>();

  const pushUnique = (items: DiscoverResultItem[]) => {
    for (const item of items) {
      if (seen.has(item.normalizedUrl)) continue;
      seen.add(item.normalizedUrl);
      collected.push(item);
      if (collected.length >= limit) break;
    }
  };

  // 2. Category match if query aligns with a known TheMealDB category
  const matchedCategory = matchCategoryFromQuery(cleanQuery);
  if (matchedCategory) {
    const catMeals = await fetchTheMealDbMeals(
      `/filter.php?c=${encodeURIComponent(matchedCategory)}`,
      fetchFn,
    );
    pushUnique(dedupeAndMapMeals(catMeals, limit, matchedCategory));
    if (collected.length >= limit) {
      return collected;
    }
  }

  // 3. Keyword fallback: try substantive words via name search & main ingredient filter
  const keywords = extractSearchKeywords(cleanQuery);
  for (const keyword of keywords.slice(0, 2)) {
    if (collected.length >= limit) break;
    const kwMeals = await fetchTheMealDbMeals(
      `/search.php?s=${encodeURIComponent(keyword)}`,
      fetchFn,
    );
    pushUnique(dedupeAndMapMeals(kwMeals, limit));

    if (collected.length < limit) {
      const ingMeals = await fetchTheMealDbMeals(
        `/filter.php?i=${encodeURIComponent(keyword.replace(/\s+/g, '_'))}`,
        fetchFn,
      );
      pushUnique(dedupeAndMapMeals(ingMeals, limit));
    }
  }

  // 4. Broad fallback if dietary-only query (e.g. "allergy friendly") yielded nothing
  if (collected.length === 0) {
    const fallbackMeals = await fetchTheMealDbMeals(
      '/filter.php?c=Vegetarian',
      fetchFn,
    );
    pushUnique(dedupeAndMapMeals(fallbackMeals, limit, 'Vegetarian'));
  }

  return collected.slice(0, limit);
}

async function fetchTheMealDbRecommendationSections(
  perSectionLimit: number,
  fetchFn: typeof fetch,
): Promise<DiscoverSection[]> {
  const sections: DiscoverSection[] = await Promise.all(
    THEMEALDB_RECOMMENDATION_SHELVES.map(async (shelf) => {
      const categoryResults = await Promise.all(
        shelf.categories.map(async (cat) => {
          try {
            const meals = await fetchTheMealDbMeals(
              `/filter.php?c=${encodeURIComponent(cat)}`,
              fetchFn,
            );
            return dedupeAndMapMeals(meals, perSectionLimit, cat);
          } catch (err) {
            console.warn(
              `[discover/themealdb] Failed to load category ${cat}:`,
              err,
            );
            return [];
          }
        }),
      );

      // Interleave across categories (e.g., Chicken + Seafood) for balanced shelves
      const merged: DiscoverResultItem[] = [];
      const seen = new Set<string>();
      const maxLen = Math.max(
        0,
        ...categoryResults.map((list) => list.length),
      );
      for (let i = 0; i < maxLen && merged.length < perSectionLimit; i++) {
        for (const list of categoryResults) {
          const candidate = list[i];
          if (!candidate || seen.has(candidate.normalizedUrl)) continue;
          seen.add(candidate.normalizedUrl);
          merged.push(candidate);
          if (merged.length >= perSectionLimit) break;
        }
      }

      return {
        id: shelf.id,
        title: shelf.title,
        query: shelf.query,
        items: merged,
      };
    }),
  );

  const hasAnyItems = sections.some((s) => s.items.length > 0);
  if (hasAnyItems) {
    const now = Date.now();
    recommendationsCache = {
      sections,
      expiresAt: now + RECOMMENDATIONS_TTL_MS,
      staleUntil: now + RECOMMENDATIONS_STALE_TTL_MS,
    };
  }

  return sections;
}

export async function getTheMealDbRecommendations(
  refreshOrOptions?:
    | boolean
    | {
        refresh?: boolean;
        perSectionLimit?: number;
        fetchFn?: typeof fetch;
      },
): Promise<{ cached: boolean; sections: DiscoverSection[] }> {
  const opts =
    typeof refreshOrOptions === 'boolean'
      ? { refresh: refreshOrOptions }
      : (refreshOrOptions ?? {});

  const refresh = opts.refresh ?? false;
  const perSectionLimit = opts.perSectionLimit ?? 6;
  const fetchFn = opts.fetchFn ?? fetch;
  const now = Date.now();

  if (!refresh && recommendationsCache) {
    if (now <= recommendationsCache.expiresAt) {
      return {
        cached: true,
        sections: recommendationsCache.sections.map((section) => ({
          ...section,
          items: section.items.slice(0, perSectionLimit),
        })),
      };
    }

    // Stale-while-revalidate: serve stale (< 24h) immediately and refresh in background
    if (now <= recommendationsCache.staleUntil) {
      if (!recommendationsRefreshInFlight) {
        recommendationsRefreshInFlight = fetchTheMealDbRecommendationSections(
          Math.max(perSectionLimit, 6),
          fetchFn,
        )
          .catch(() => [])
          .finally(() => {
            recommendationsRefreshInFlight = null;
          });
      }
      return {
        cached: true,
        sections: recommendationsCache.sections.map((section) => ({
          ...section,
          items: section.items.slice(0, perSectionLimit),
        })),
      };
    }
  }

  const sections = await fetchTheMealDbRecommendationSections(
    perSectionLimit,
    fetchFn,
  );

  return {
    cached: false,
    sections,
  };
}

/**
 * Warms the Discover Home recommendations cache in the background on server boot.
 */
export async function warmDiscoverRecommendations(): Promise<void> {
  await getTheMealDbRecommendations({ perSectionLimit: 6 });
}

function normalizeTheMealDbMeasure(rawMeasure: string): string {
  return rawMeasure
    .trim()
    .replace(/\btblsp\.?\b/gi, 'tbsp')
    .replace(/\btbs\.?\b/gi, 'tbsp')
    .replace(/(\d)(g|kg|ml|l|oz|lb)\b/gi, '$1 $2');
}

function parseTheMealDbIngredients(meal: TheMealDbRawMeal): Ingredient[] {
  const ingredients: Ingredient[] = [];

  for (let i = 1; i <= 20; i++) {
    const rawIng = asNonEmptyString(meal[`strIngredient${i}`]);
    if (!rawIng || rawIng.toLowerCase() === 'null') continue;

    const rawMeasure = asNonEmptyString(meal[`strMeasure${i}`]);
    const hasMeasure =
      rawMeasure.length > 0 && rawMeasure.toLowerCase() !== 'null';

    if (!hasMeasure) {
      ingredients.push(parseIngredientLine(rawIng, ingredients.length));
      continue;
    }

    const normalizedMeasure = normalizeTheMealDbMeasure(rawMeasure);
    const startsWithAmount = /^(?:\d|[\u00BC-\u00BE\u2150-\u215E])/.test(
      normalizedMeasure,
    );

    if (startsWithAmount) {
      ingredients.push(
        parseIngredientLine(
          `${normalizedMeasure} ${rawIng}`,
          ingredients.length,
        ),
      );
    } else {
      // Check if it starts with a known unit word like "Pinch" or "Handful"
      const parsed = parseIngredientLine(
        `${normalizedMeasure} ${rawIng}`,
        ingredients.length,
      );
      if (parsed.unit) {
        ingredients.push(parsed);
      } else {
        const base = parseIngredientLine(rawIng, ingredients.length);
        base.notes = base.notes
          ? `${base.notes}; ${rawMeasure}`
          : rawMeasure;
        ingredients.push(base);
      }
    }
  }

  return ingredients;
}

function parseTheMealDbSteps(rawInstructions: string): RecipeStep[] {
  const lines = rawInstructions
    .split(/\r?\n/)
    .map((line) =>
      line
        .trim()
        .replace(/^(?:step\s*\d+\s*[:.)\-]*\s*|\d+[.)]\s+)/i, '')
        .trim(),
    )
    .filter((line) => line.length > 1);

  return lines.map((text, idx) => ({
    id: `step-${idx + 1}`,
    order: idx + 1,
    text,
  }));
}

function parseTheMealDbTags(meal: TheMealDbRawMeal): string[] {
  const set = new Set<string>();
  const addTag = (raw: string) => {
    const cleaned = raw.trim().toLowerCase();
    if (cleaned && cleaned.length <= 50) {
      set.add(cleaned);
    }
  };

  addTag(asNonEmptyString(meal.strCategory));
  addTag(asNonEmptyString(meal.strArea));

  const rawTags = asNonEmptyString(meal.strTags);
  if (rawTags) {
    for (const part of rawTags.split(',')) {
      addTag(part);
    }
  }

  return Array.from(set).slice(0, 10);
}

export async function lookupTheMealDbById(
  idMeal: string,
  fetchFn: typeof fetch = fetch,
): Promise<TheMealDbExtractedRecipe | null> {
  const cleanId = idMeal.trim();
  if (!/^\d+$/.test(cleanId)) return null;

  const meals = await fetchTheMealDbMeals(
    `/lookup.php?i=${encodeURIComponent(cleanId)}`,
    fetchFn,
  );
  const meal = meals[0];
  if (!meal) return null;

  const title = asNonEmptyString(meal.strMeal);
  if (!title) return null;

  const ingredients = parseTheMealDbIngredients(meal);
  const steps = parseTheMealDbSteps(asNonEmptyString(meal.strInstructions));
  const tags = parseTheMealDbTags(meal);
  const thumb = asNonEmptyString(meal.strMealThumb);
  const remoteImageUrl =
    thumb.startsWith('http://') || thumb.startsWith('https://')
      ? thumb.replace(/\/preview$/, '')
      : null;

  const rawSource = asNonEmptyString(meal.strSource);
  const notes =
    rawSource.startsWith('http://') || rawSource.startsWith('https://')
      ? `Original source: ${rawSource}`
      : null;

  const resolvedId = asNonEmptyString(meal.idMeal) || cleanId;

  return {
    sourceUrl: buildTheMealDbUrl(resolvedId),
    recipe: {
      title: title.slice(0, 255),
      servings: 4,
      prepMinutes: null,
      cookMinutes: null,
      ingredients,
      steps,
      tags,
      notes,
      remoteImageUrl,
    },
  };
}
