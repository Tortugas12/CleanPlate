import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { recipes } from '@/db/schema';
import { requireAuth } from '@/server/auth';
import {
  DISCOVER_CATEGORY_QUERIES,
  getDiscoverRecommendations,
  normalizeRecipeUrl,
  searchRecipes,
  type DiscoverCategorySlug,
  type DiscoverResultItem,
} from '@/server/discover/search';

export const dynamic = 'force-dynamic';

const CATEGORY_SLUGS = [
  'gluten-free',
  'allergy-friendly',
  'quick-meals',
  'dessert',
  'weeknight-dinners',
  'high-protein',
  'vegetarian',
  'one-pot',
] as const;

const discoverQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  category: z.enum(CATEGORY_SLUGS).optional(),
  mode: z.enum(['search', 'recommendations']).optional(),
  refresh: z.enum(['1', '0']).optional(),
});

export interface DiscoverCard extends DiscoverResultItem {
  savedRecipeId: string | null;
}

async function getSavedRecipeUrlMap(
  householdId: string,
): Promise<Map<string, string>> {
  const rows = await db
    .select({
      id: recipes.id,
      sourceUrl: recipes.sourceUrl,
    })
    .from(recipes)
    .where(eq(recipes.householdId, householdId));

  const map = new Map<string, string>();
  for (const row of rows) {
    if (!row.sourceUrl) continue;
    const normalized = normalizeRecipeUrl(row.sourceUrl);
    if (normalized && !map.has(normalized)) {
      map.set(normalized, row.id);
    }
  }
  return map;
}

function attachSavedStatus(
  items: DiscoverResultItem[],
  savedMap: Map<string, string>,
): DiscoverCard[] {
  return items.map((item) => ({
    ...item,
    savedRecipeId: savedMap.get(item.normalizedUrl) ?? null,
  }));
}

export async function GET(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const { searchParams } = new URL(request.url);
  const parsed = discoverQuerySchema.safeParse({
    q: searchParams.get('q') ?? undefined,
    category: searchParams.get('category') ?? undefined,
    mode: searchParams.get('mode') ?? undefined,
    refresh: searchParams.get('refresh') ?? undefined,
  });

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid search parameters' },
      { status: 400 },
    );
  }

  const { q, category, refresh } = parsed.data;
  const hasQuery = Boolean(q && q.length > 0);
  const hasCategory = Boolean(category);
  const effectiveMode =
    parsed.data.mode ?? (hasQuery || hasCategory ? 'search' : 'recommendations');
  const shouldRefresh = refresh === '1';

  const savedMap = await getSavedRecipeUrlMap(auth.user.householdId);

  if (effectiveMode === 'recommendations' && !hasQuery && !hasCategory) {
    const rec = await getDiscoverRecommendations({ refresh: shouldRefresh });
    if (!rec.ok) {
      const status = rec.errorCode === 'rate_limited' ? 429 : 502;
      return NextResponse.json(
        {
          mode: 'recommendations',
          errorCode: rec.errorCode,
          message: rec.message,
          sections: [],
        },
        { status },
      );
    }

    return NextResponse.json({
      mode: 'recommendations',
      provider: rec.provider,
      cached: rec.cached,
      rateLimited: rec.rateLimited ?? false,
      fallbackUsed: rec.fallbackUsed ?? false,
      fallbackReason: rec.fallbackReason ?? null,
      message: rec.message ?? null,
      sections: rec.sections.map((section) => ({
        ...section,
        items: attachSavedStatus(section.items, savedMap),
      })),
    });
  }

  const categoryQuery = category
    ? DISCOVER_CATEGORY_QUERIES[category as DiscoverCategorySlug].query
    : '';
  const searchQuery = hasQuery
    ? hasCategory
      ? `${q} ${DISCOVER_CATEGORY_QUERIES[category as DiscoverCategorySlug].label}`
      : (q as string)
    : categoryQuery;

  const outcome = await searchRecipes({
    query: searchQuery,
    isPreset: !hasQuery && hasCategory,
    refresh: shouldRefresh,
  });

  if (!outcome.ok) {
    const status =
      outcome.errorCode === 'rate_limited'
        ? 429
        : outcome.errorCode === 'invalid_query'
          ? 400
          : 502;
    return NextResponse.json(
      {
        mode: 'search',
        query: searchQuery,
        category: category ?? null,
        errorCode: outcome.errorCode,
        message: outcome.message,
        items: [],
      },
      { status },
    );
  }

  return NextResponse.json({
    mode: 'search',
    query: searchQuery,
    category: category ?? null,
    provider: outcome.provider,
    cached: outcome.cached,
    enriching: outcome.enriching ?? false,
    fallbackUsed: outcome.fallbackUsed ?? false,
    fallbackReason: outcome.fallbackReason ?? null,
    items: attachSavedStatus(outcome.items, savedMap),
  });
}
