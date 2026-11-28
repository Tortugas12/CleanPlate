import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildRecipeSearchQuery,
  decodeDuckDuckGoUrl,
  decodeHtmlEntities,
  getDiscoverRecommendations,
  isBlockedRecipeDomain,
  mapBraveResults,
  mapSearxngResults,
  normalizeRecipeUrl,
  parseDuckDuckGoHtml,
  resetDiscoverCacheAndPacingForTests,
  searchRecipes,
} from '@/server/discover/search';

const DDG_FIXTURE_HTML = `
<html>
<body>
  <div class="results">
    <div class="result results_links">
      <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.seriouseats.com%2Fgarlic-butter-pasta-recipe%3Futm_source%3Dddg%23comments">
        Garlic Butter Pasta Recipe &amp; Tips
      </a>
      <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.seriouseats.com%2Fgarlic-butter-pasta-recipe">
        Creamy <b>garlic</b> butter pasta ready in 15 minutes&#39; prep!
      </a>
    </div>
    <div class="result results_links">
      <a href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.pinterest.com%2Fpin%2F12345" class="result__a">
        Pinterest Pasta Pin
      </a>
      <div class="result__snippet">Save this pin for later.</div>
    </div>
    <div class="result results_links">
      <a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fseriouseats.com%2Fgarlic-butter-pasta-recipe%2F">
        Duplicate Garlic Butter Pasta
      </a>
      <div class="result__snippet">Duplicate URL with trailing slash and no www.</div>
    </div>
    <div class="result results_links">
      <a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.budgetbytes.com%2Flemon-chicken%2F">
        Lemon Herb Chicken &quot;Skillet&quot;
      </a>
      <span class="result__snippet">Easy weeknight chicken &lt;30 mins.</span>
    </div>
  </div>
</body>
</html>
`;

const DDG_LITE_FIXTURE_HTML = `
<html>
<body>
  <table>
    <tr>
      <td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.recipetineats.com%2Fgarlic-shrimp%2F" class="result-link">Garlic Butter Shrimp</a></td>
    </tr>
    <tr>
      <td class="result-snippet">Ready in 10 minutes with fresh lemon.</td>
    </tr>
  </table>
</body>
</html>
`;

describe('discover search helpers', () => {
  beforeEach(() => {
    resetDiscoverCacheAndPacingForTests();
    delete process.env.SEARXNG_URL;
    delete process.env.BRAVE_SEARCH_API_KEY;
  });

  afterEach(() => {
    delete process.env.SEARXNG_URL;
    delete process.env.BRAVE_SEARCH_API_KEY;
    vi.restoreAllMocks();
  });

  it('decodes DuckDuckGo uddg redirect links including protocol-relative URLs', () => {
    expect(
      decodeDuckDuckGoUrl(
        '//duckduckgo.com/l/?uddg=https%3A%2F%2Fcooking.nytimes.com%2Frecipes%2F123&amp;rut=abc',
      ),
    ).toBe('https://cooking.nytimes.com/recipes/123');

    expect(
      decodeDuckDuckGoUrl(
        'https://duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.allrecipes.com%2Frecipe%2F1%2F',
      ),
    ).toBe('https://www.allrecipes.com/recipe/1/');

    expect(decodeDuckDuckGoUrl('https://www.recipetineats.com/tacos/')).toBe(
      'https://www.recipetineats.com/tacos/',
    );
  });

  it('decodes named and numeric HTML entities', () => {
    expect(
      decodeHtmlEntities(
        'Mom&#39;s &quot;Best&quot; Mac &amp; Cheese &lt;3&#x21; &#8212; Easy',
      ),
    ).toBe('Mom\'s "Best" Mac & Cheese <3! — Easy');
  });

  it('normalizes URLs by stripping www, tracking params, fragments, and trailing slashes', () => {
    expect(
      normalizeRecipeUrl(
        'https://WWW.SeriousEats.com/pasta-recipe/?utm_source=x&fbclid=y&gclid=z&page=2#top',
      ),
    ).toBe('https://seriouseats.com/pasta-recipe?page=2');

    expect(normalizeRecipeUrl('https://example.com/')).toBe(
      'https://example.com',
    );
    expect(normalizeRecipeUrl('javascript:alert(1)')).toBeNull();
  });

  it('filters out non-recipe domains', () => {
    expect(isBlockedRecipeDomain('www.pinterest.com')).toBe(true);
    expect(isBlockedRecipeDomain('pinterest.co.uk')).toBe(true);
    expect(isBlockedRecipeDomain('old.reddit.com')).toBe(true);
    expect(isBlockedRecipeDomain('youtube.com')).toBe(true);
    expect(isBlockedRecipeDomain('youtu.be')).toBe(true);
    expect(isBlockedRecipeDomain('tiktok.com')).toBe(true);
    expect(isBlockedRecipeDomain('amazon.com')).toBe(true);
    expect(isBlockedRecipeDomain('wikipedia.org')).toBe(true);
    expect(isBlockedRecipeDomain('seriouseats.com')).toBe(false);
    expect(isBlockedRecipeDomain('minimalistbaker.com')).toBe(false);
  });

  it('appends recipe to queries that do not already contain recipe/recipes', () => {
    expect(buildRecipeSearchQuery('gluten free tacos')).toBe(
      'gluten free tacos recipe',
    );
    expect(buildRecipeSearchQuery('quick pasta recipes')).toBe(
      'quick pasta recipes',
    );
  });

  it('parses DuckDuckGo HTML and Lite fixtures, decodes entities, filters blocked domains, and deduplicates normalized URLs', () => {
    const items = parseDuckDuckGoHtml(DDG_FIXTURE_HTML);
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      title: 'Garlic Butter Pasta Recipe & Tips',
      url: 'https://www.seriouseats.com/garlic-butter-pasta-recipe?utm_source=ddg#comments',
      normalizedUrl: 'https://seriouseats.com/garlic-butter-pasta-recipe',
      domain: 'seriouseats.com',
      snippet: "Creamy garlic butter pasta ready in 15 minutes' prep!",
    });
    expect(items[1]).toEqual({
      title: 'Lemon Herb Chicken "Skillet"',
      url: 'https://www.budgetbytes.com/lemon-chicken/',
      normalizedUrl: 'https://budgetbytes.com/lemon-chicken',
      domain: 'budgetbytes.com',
      snippet: 'Easy weeknight chicken <30 mins.',
    });

    const liteItems = parseDuckDuckGoHtml(DDG_LITE_FIXTURE_HTML);
    expect(liteItems).toHaveLength(1);
    expect(liteItems[0]).toMatchObject({
      title: 'Garlic Butter Shrimp',
      domain: 'recipetineats.com',
      snippet: 'Ready in 10 minutes with fresh lemon.',
    });
  });

  it('maps SearXNG and Brave JSON responses and filters blocked domains', () => {
    const mapped = mapSearxngResults({
      results: [
        {
          title: 'GF Pancakes',
          url: 'https://www.kingarthurbaking.com/recipes/gf-pancakes/',
          content: 'Fluffy gluten-free pancakes.',
        },
        {
          title: 'YouTube Video',
          url: 'https://www.youtube.com/watch?v=123',
          content: 'Watch now',
        },
      ],
    });
    expect(mapped).toHaveLength(1);
    expect(mapped[0]?.domain).toBe('kingarthurbaking.com');
    expect(mapped[0]?.normalizedUrl).toBe(
      'https://kingarthurbaking.com/recipes/gf-pancakes',
    );

    const braveMapped = mapBraveResults({
      web: {
        results: [
          {
            title: 'Brave Salmon Bowl',
            url: 'https://www.skinnytaste.com/salmon-bowl/',
            description: 'Healthy weeknight salmon rice bowl.',
          },
          {
            title: 'Pinterest Board',
            url: 'https://www.pinterest.com/pin/999',
            description: 'Ignore this pin.',
          },
        ],
      },
    });
    expect(braveMapped).toHaveLength(1);
    expect(braveMapped[0]?.domain).toBe('skinnytaste.com');
  });

  it('uses TTL cache on repeat searches and bypasses when refresh is true', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => {
      return new Response(DDG_FIXTURE_HTML, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    });

    const first = await searchRecipes({
      query: 'garlic butter pasta',
      fetchFn: fetchMock,
    });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.cached).toBe(false);
      expect(first.provider).toBe('duckduckgo');
      expect(first.items).toHaveLength(2);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const second = await searchRecipes({
      query: 'garlic butter pasta',
      fetchFn: fetchMock,
    });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.cached).toBe(true);
      expect(second.items).toHaveLength(2);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const refreshed = await searchRecipes({
      query: 'garlic butter pasta',
      refresh: true,
      fetchFn: fetchMock,
    });
    expect(refreshed.ok).toBe(true);
    if (refreshed.ok) {
      expect(refreshed.cached).toBe(false);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('follows multi-tier order: SearXNG (403) -> Brave -> DDG HTML (202) -> DDG Lite -> TheMealDB fallback', async () => {
    process.env.SEARXNG_URL = 'http://searxng.local:8080';
    process.env.BRAVE_SEARCH_API_KEY = 'test-brave-key';
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // SearXNG 403 -> Brave succeeds
    const braveFallbackFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Forbidden', { status: 403 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            web: {
              results: [
                {
                  title: 'Brave Taco Recipe',
                  url: 'https://www.loveandlemons.com/tacos/',
                  description: 'Fresh vegetarian tacos.',
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const braveOutcome = await searchRecipes({
      query: 'tacos',
      fetchFn: braveFallbackFetch,
    });
    expect(braveOutcome.ok).toBe(true);
    if (braveOutcome.ok) {
      expect(braveOutcome.provider).toBe('brave');
      expect(braveOutcome.items[0]?.title).toBe('Brave Taco Recipe');
    }
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('search.formats'),
    );

    resetDiscoverCacheAndPacingForTests();

    // SearXNG 500 -> Brave 429 -> DDG HTML 202 -> DDG Lite 200
    const ddgLiteFallbackFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Server Error', { status: 500 }))
      .mockResolvedValueOnce(new Response('Rate Limited', { status: 429 }))
      .mockResolvedValueOnce(new Response('Challenge', { status: 202 }))
      .mockResolvedValueOnce(new Response(DDG_LITE_FIXTURE_HTML, { status: 200 }));

    const ddgLiteOutcome = await searchRecipes({
      query: 'garlic shrimp',
      fetchFn: ddgLiteFallbackFetch,
    });
    expect(ddgLiteOutcome.ok).toBe(true);
    if (ddgLiteOutcome.ok) {
      expect(ddgLiteOutcome.provider).toBe('duckduckgo');
      expect(ddgLiteOutcome.items[0]?.title).toBe('Garlic Butter Shrimp');
    }
    expect(ddgLiteFallbackFetch).toHaveBeenCalledTimes(4);

    resetDiscoverCacheAndPacingForTests();
    delete process.env.SEARXNG_URL;
    delete process.env.BRAVE_SEARCH_API_KEY;

    // DDG HTML 202 -> DDG Lite 202 -> TheMealDB fallback
    const mealDbFallbackFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Challenge', { status: 202 }))
      .mockResolvedValueOnce(new Response('Challenge', { status: 202 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            meals: [
              {
                idMeal: '52772',
                strMeal: 'Teriyaki Chicken Casserole',
                strCategory: 'Chicken',
                strArea: 'Japanese',
                strMealThumb:
                  'https://www.themealdb.com/images/media/meals/wvpsxx1468256321.jpg',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const mealDbOutcome = await searchRecipes({
      query: 'teriyaki chicken',
      fetchFn: mealDbFallbackFetch,
    });
    expect(mealDbOutcome.ok).toBe(true);
    if (mealDbOutcome.ok) {
      expect(mealDbOutcome.provider).toBe('themealdb');
      expect(mealDbOutcome.fallbackUsed).toBe(true);
      expect(mealDbOutcome.fallbackReason).toContain('rate-limited');
      expect(mealDbOutcome.items[0]?.url).toBe(
        'https://www.themealdb.com/meal/52772',
      );
      expect(mealDbOutcome.items[0]?.imageUrl).toContain('/preview');
    }
  });

  it('uses TheMealDB directly for zero-config recommendations and never calls DuckDuckGo', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      expect(url).not.toContain('duckduckgo.com');
      expect(url).toContain('themealdb.com');
      const cat = new URL(url).searchParams.get('c') ?? 'Meal';
      return new Response(
        JSON.stringify({
          meals: [
            {
              idMeal: `${cat.length}10`,
              strMeal: `${cat} Delight`,
              strMealThumb: `https://www.themealdb.com/images/media/meals/${cat}.jpg`,
            },
          ],
        }),
        { status: 200 },
      );
    });

    const rec = await getDiscoverRecommendations({
      perSectionLimit: 4,
      fetchFn: fetchMock,
    });
    expect(rec.ok).toBe(true);
    if (rec.ok) {
      expect(rec.provider).toBe('themealdb');
      expect(rec.fallbackUsed).toBeUndefined();
      expect(rec.sections).toHaveLength(4);
    }
  });

  it('uses SearXNG for recommendations when configured and falls back per-shelf to TheMealDB without hitting DDG', async () => {
    process.env.SEARXNG_URL = 'http://searxng.local:8080';
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    let searxCalls = 0;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      expect(url).not.toContain('duckduckgo.com');
      if (url.startsWith('http://searxng.local:8080')) {
        searxCalls++;
        if (searxCalls === 1) {
          return new Response(
            JSON.stringify({
              results: [
                {
                  title: 'SearXNG Weeknight Pasta',
                  url: 'https://www.seriouseats.com/pasta/',
                  content: 'Quick dinner.',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response('SearXNG down', { status: 500 });
      }
      // TheMealDB fallback for failed shelf
      return new Response(
        JSON.stringify({
          meals: [
            {
              idMeal: '52800',
              strMeal: 'Fallback MealDB Dish',
              strMealThumb:
                'https://www.themealdb.com/images/media/meals/52800.jpg',
            },
          ],
        }),
        { status: 200 },
      );
    });

    const rec = await getDiscoverRecommendations({
      perSectionLimit: 3,
      fetchFn: fetchMock,
    });
    expect(rec.ok).toBe(true);
    if (rec.ok) {
      expect(rec.fallbackUsed).toBe(true);
      expect(rec.sections).toHaveLength(4);
      expect(rec.sections[0]?.items[0]?.title).toBe('SearXNG Weeknight Pasta');
      expect(rec.sections[1]?.items[0]?.domain).toBe('themealdb.com');
    }
  });
});
