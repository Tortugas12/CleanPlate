import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getTheMealDbRecommendations,
  lookupTheMealDbById,
  resetTheMealDbCacheForTests,
  searchTheMealDb,
} from '@/server/discover/themealdb';
import { runExtractionPipeline } from '@/server/extract/pipeline';

const SAMPLE_MEAL = {
  idMeal: '52772',
  strMeal: 'Teriyaki Chicken Casserole',
  strCategory: 'Chicken',
  strArea: 'Japanese',
  strInstructions:
    'STEP 1\r\nPreheat oven to 350 degrees F.\r\n\r\nStep 2: Brown chicken in soy sauce.\r\n3. Bake for 45 minutes.',
  strMealThumb:
    'https://www.themealdb.com/images/media/meals/wvpsxx1468256321.jpg',
  strTags: 'Meat,Casserole,Chicken',
  strSource: 'https://example.com/original-teriyaki',
  strIngredient1: 'soy sauce',
  strMeasure1: '3/4 cup',
  strIngredient2: 'chicken breasts',
  strMeasure2: '200g',
  strIngredient3: 'ginger',
  strMeasure3: '1 tblsp',
  strIngredient4: 'sesame seeds',
  strMeasure4: 'To serve',
  strIngredient5: '',
  strMeasure5: '',
  strIngredient6: null,
  strMeasure6: null,
};

describe('TheMealDB adapter & direct extractor', () => {
  beforeEach(() => {
    resetTheMealDbCacheForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('looks up a meal by ID and zips ingredients, steps, tags, and full-res image', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ meals: [SAMPLE_MEAL] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const result = await lookupTheMealDbById('52772', fetchMock);
    expect(result).not.toBeNull();
    expect(result?.sourceUrl).toBe('https://www.themealdb.com/meal/52772');
    expect(result?.recipe.title).toBe('Teriyaki Chicken Casserole');
    expect(result?.recipe.remoteImageUrl).toBe(
      'https://www.themealdb.com/images/media/meals/wvpsxx1468256321.jpg',
    );
    expect(result?.recipe.ingredients).toHaveLength(4);
    expect(result?.recipe.ingredients[0]).toMatchObject({
      quantity: 0.75,
      unit: 'cup',
      name: 'soy sauce',
    });
    expect(result?.recipe.ingredients[1]).toMatchObject({
      quantity: 200,
      unit: 'g',
      name: 'chicken breasts',
    });
    expect(result?.recipe.ingredients[2]).toMatchObject({
      quantity: 1,
      unit: 'tbsp',
      name: 'ginger',
    });
    expect(result?.recipe.ingredients[3]).toMatchObject({
      quantity: null,
      name: 'sesame seeds',
      notes: 'To serve',
    });
    expect(result?.recipe.steps).toEqual([
      { id: 'step-1', order: 1, text: 'Preheat oven to 350 degrees F.' },
      { id: 'step-2', order: 2, text: 'Brown chicken in soy sauce.' },
      { id: 'step-3', order: 3, text: 'Bake for 45 minutes.' },
    ]);
    expect(result?.recipe.tags).toEqual([
      'chicken',
      'japanese',
      'meat',
      'casserole',
    ]);
    expect(result?.recipe.notes).toBe(
      'Original source: https://example.com/original-teriyaki',
    );
  });

  it('returns null for invalid or missing meal IDs', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ meals: null }), { status: 200 }),
    );
    expect(await lookupTheMealDbById('not-a-number', fetchMock)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    expect(await lookupTheMealDbById('999999', fetchMock)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('searches TheMealDB by name and falls back to category/ingredient when direct search is empty', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('/search.php?s=lemon%20garlic%20chicken')) {
          return new Response(JSON.stringify({ meals: null }), { status: 200 });
        }
        if (url.includes('/filter.php?c=Chicken')) {
          return new Response(
            JSON.stringify({
              meals: [
                {
                  idMeal: '52772',
                  strMeal: 'Teriyaki Chicken Casserole',
                  strMealThumb:
                    'https://www.themealdb.com/images/media/meals/wvpsxx1468256321.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ meals: [] }), { status: 200 });
      });

    const items = await searchTheMealDb('lemon garlic chicken', 5, fetchMock);
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({
      title: 'Teriyaki Chicken Casserole',
      url: 'https://www.themealdb.com/meal/52772',
      normalizedUrl: 'https://themealdb.com/meal/52772',
      domain: 'themealdb.com',
      snippet: 'Chicken — Full ingredients & steps ready to import.',
      imageUrl:
        'https://www.themealdb.com/images/media/meals/wvpsxx1468256321.jpg/preview',
    });
  });

  it('caches TheMealDB recommendations for 30 minutes and supports refresh', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      const cat = new URL(url).searchParams.get('c') ?? 'Meal';
      return new Response(
        JSON.stringify({
          meals: [
            {
              idMeal: `${cat.length}01`,
              strMeal: `${cat} Special`,
              strMealThumb: `https://www.themealdb.com/images/media/meals/${cat}.jpg`,
            },
          ],
        }),
        { status: 200 },
      );
    });

    const first = await getTheMealDbRecommendations({
      perSectionLimit: 4,
      fetchFn: fetchMock,
    });
    expect(first.cached).toBe(false);
    expect(first.sections).toHaveLength(4);
    expect(first.sections[0]?.items[0]?.imageUrl).toContain('/preview');
    const callsAfterFirst = fetchMock.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThanOrEqual(4);

    const second = await getTheMealDbRecommendations({
      perSectionLimit: 4,
      fetchFn: fetchMock,
    });
    expect(second.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterFirst);

    const refreshed = await getTheMealDbRecommendations({
      refresh: true,
      perSectionLimit: 4,
      fetchFn: fetchMock,
    });
    expect(refreshed.cached).toBe(false);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });

  it('extracts TheMealDB URLs directly in runExtractionPipeline without HTML scraping', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ meals: [SAMPLE_MEAL] }), { status: 200 }),
    );

    const res = await runExtractionPipeline({
      url: 'https://www.themealdb.com/meal/52772',
      fetchFn: fetchMock,
    });

    expect(res.status).toBe('ok');
    if (res.status === 'ok') {
      expect(res.extractor).toBe('themealdb');
      expect(res.sourceType).toBe('web');
      expect(res.sourceUrl).toBe('https://www.themealdb.com/meal/52772');
      expect(res.recipe.title).toBe('Teriyaki Chicken Casserole');
      expect(res.recipe.ingredients).toHaveLength(4);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      '/lookup.php?i=52772',
    );
  });
});
