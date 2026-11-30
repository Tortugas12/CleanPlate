import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:dns/promises', () => ({
  default: {
    lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
  },
}));

import {
  buildRecipeSearchQuery,
  decodeDuckDuckGoUrl,
  decodeHtmlEntities,
  enrichSearchResults,
  extractRecipeMetadataFromHtml,
  getDiscoverRecommendations,
  isBlockedRecipeDomain,
  isListicleOrRoundup,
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
      enrich: false,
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
      enrich: false,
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
      enrich: false,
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
      enrich: false,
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
      enrich: false,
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
      enrich: false,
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

  it('serves Discover Home recommendations directly from TheMealDB even when SEARXNG_URL is configured', async () => {
    process.env.SEARXNG_URL = 'http://searxng.local:8080';

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      expect(url).not.toContain('searxng.local');
      expect(url).not.toContain('duckduckgo.com');
      expect(url).toContain('themealdb.com');
      const cat = new URL(url).searchParams.get('c') ?? 'Meal';
      return new Response(
        JSON.stringify({
          meals: [
            {
              idMeal: `${cat.length}20`,
              strMeal: `${cat} Special`,
              strMealThumb: `https://www.themealdb.com/images/media/meals/${cat}.jpg`,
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
      expect(rec.provider).toBe('themealdb');
      expect(rec.fallbackUsed).toBeUndefined();
      expect(rec.sections).toHaveLength(4);
      expect(rec.sections[0]?.items[0]?.domain).toBe('themealdb.com');
    }
  });

  it('filters listicle/roundup titles and paths without blocking single recipes with numbers', () => {
    expect(
      isListicleOrRoundup(
        '28 meals for busy weeknights',
        'https://example.com/28-meals-for-weeknights',
      ),
    ).toBe(true);
    expect(
      isListicleOrRoundup(
        '50 Easy Weeknight Dinners',
        'https://example.com/dinners',
      ),
    ).toBe(true);
    expect(
      isListicleOrRoundup(
        'Top 15 Healthy Recipes to Try',
        'https://example.com/healthy',
      ),
    ).toBe(true);
    expect(
      isListicleOrRoundup(
        'Creamy Pasta Ideas',
        'https://www.bonappetit.com/collections/pasta',
      ),
    ).toBe(true);
    expect(
      isListicleOrRoundup(
        'Chicken Favorites',
        'https://www.delish.com/cooking/recipe-ideas/g123/chicken',
      ),
    ).toBe(true);

    // Single recipes with numbers MUST NOT be blocked
    expect(
      isListicleOrRoundup(
        '30-Minute Garlic Butter Chicken',
        'https://www.budgetbytes.com/30-minute-garlic-butter-chicken/',
      ),
    ).toBe(false);
    expect(
      isListicleOrRoundup(
        '3-Ingredient Pancakes',
        'https://www.seriouseats.com/3-ingredient-pancakes',
      ),
    ).toBe(false);
    expect(
      isListicleOrRoundup(
        '15-Minute Spicy Sesame Noodles',
        'https://example.com/recipes/15-minute-sesame-noodles',
      ),
    ).toBe(false);
  });

  it('extracts SearXNG img_src, thumbnail_src, and thumbnail fields and drops listicles', () => {
    const mapped = mapSearxngResults({
      results: [
        {
          title: '50 Easy Dinner Recipes',
          url: 'https://www.delish.com/cooking/recipe-ideas/g1/50-dinners/',
          content: 'Roundup',
        },
        {
          title: 'Crispy Tofu Stir Fry',
          url: 'https://www.minimalistbaker.com/crispy-tofu-stir-fry/',
          content: 'Easy weeknight tofu.',
          thumbnail_src: 'https://minimalistbaker.com/tofu.jpg',
        },
        {
          title: 'Lemon Garlic Salmon',
          url: 'https://www.recipetineats.com/lemon-garlic-salmon/',
          content: 'Juicy baked salmon.',
          img_src: 'https://recipetineats.com/salmon.jpg',
        },
      ],
    });

    expect(mapped).toHaveLength(2);
    expect(mapped[0]?.imageUrl).toBe('https://minimalistbaker.com/tofu.jpg');
    expect(mapped[1]?.imageUrl).toBe('https://recipetineats.com/salmon.jpg');
  });

  it('extracts JSON-LD Recipe.image, og:image, relative URLs, and ItemList schema from HTML', () => {
    const recipeHtml = `
      <html>
        <head>
          <title>Garlic Butter Salmon - Test Kitchen</title>
          <link rel="canonical" href="https://example.com/recipes/garlic-salmon" />
          <meta property="og:image" content="/images/og-salmon.jpg" />
          <script type="application/ld+json">
            {
              "@context": "https://schema.org",
              "@graph": [
                {
                  "@type": "Recipe",
                  "name": "Garlic Butter Salmon",
                  "image": [{ "@type": "ImageObject", "url": "/images/recipe-hero.jpg" }]
                }
              ]
            }
          </script>
        </head>
      </html>
    `;

    expect(
      extractRecipeMetadataFromHtml(
        recipeHtml,
        'https://example.com/recipes/garlic-salmon',
      ),
    ).toEqual({
      hasRecipeSchema: true,
      hasItemListSchema: false,
      pageTitle: 'Garlic Butter Salmon - Test Kitchen',
      imageUrl: 'https://example.com/images/recipe-hero.jpg',
    });

    const itemListHtml = `
      <html>
        <head>
          <title>25 Best Weeknight Chicken Recipes</title>
          <script type="application/ld+json">
            { "@context": "https://schema.org", "@type": "ItemList", "numberOfItems": 25 }
          </script>
        </head>
      </html>
    `;

    expect(
      extractRecipeMetadataFromHtml(itemListHtml, 'https://example.com/chicken'),
    ).toEqual({
      hasRecipeSchema: false,
      hasItemListSchema: true,
      pageTitle: '25 Best Weeknight Chicken Recipes',
      imageUrl: null,
    });
  });

  it('enriches search results in parallel, drops ItemList roundups, ranks Recipe+image first, and caches enriched results', async () => {
    process.env.SEARXNG_URL = 'http://searxng.local:8080';

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('http://searxng.local:8080')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                title: 'Chicken Dinner Ideas',
                url: 'https://blog-a.example/chicken-guide',
                content: 'Lots of chicken.',
              },
              {
                title: 'Simple Tomato Soup',
                url: 'https://blog-b.example/tomato-soup',
                content: 'Cozy soup.',
              },
              {
                title: 'Garlic Butter Chicken',
                url: 'https://blog-c.example/garlic-chicken',
                content: 'Juicy skillet chicken.',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('blog-a.example')) {
        return new Response(
          `<html><head>
            <title>30 Best Chicken Recipes for Dinner</title>
            <script type="application/ld+json">{"@type":"ItemList"}</script>
          </head></html>`,
          { status: 200, headers: { 'Content-Type': 'text/html' } },
        );
      }

      if (url.includes('blog-b.example')) {
        return new Response(
          '<html><head><title>Simple Tomato Soup</title></head></html>',
          { status: 200, headers: { 'Content-Type': 'text/html' } },
        );
      }

      return new Response(
        `<html><head>
          <title>Garlic Butter Chicken</title>
          <meta property="og:image" content="https://cdn.blog-c.example/chicken.webp" />
          <script type="application/ld+json">{"@type":"Recipe","name":"Garlic Butter Chicken"}</script>
        </head></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    });

    const first = await searchRecipes({
      query: 'chicken soup',
      fetchFn: fetchMock,
    });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.cached).toBe(false);
      expect(first.items).toHaveLength(2);
      expect(first.items[0]?.title).toBe('Garlic Butter Chicken');
      expect(first.items[0]?.imageUrl).toBe(
        'https://cdn.blog-c.example/chicken.webp',
      );
      expect(first.items[1]?.title).toBe('Simple Tomato Soup');
    }

    const callsAfterFirst = fetchMock.mock.calls.length;
    const second = await searchRecipes({
      query: 'chicken soup',
      fetchFn: fetchMock,
    });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.cached).toBe(true);
      expect(second.items[0]?.imageUrl).toBe(
        'https://cdn.blog-c.example/chicken.webp',
      );
    }
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterFirst);

    // Direct enrichSearchResults preserves TheMealDB items without fetching
    const direct = await enrichSearchResults(
      [
        {
          title: 'MealDB Dish',
          url: 'https://www.themealdb.com/meal/1234',
          normalizedUrl: 'https://themealdb.com/meal/1234',
          domain: 'themealdb.com',
          snippet: 'Built-in dish',
          imageUrl: 'https://www.themealdb.com/images/media/meals/1234.jpg',
        },
      ],
      vi.fn<typeof fetch>(),
    );
    expect(direct).toHaveLength(1);
  });

  it('filters non-numbered roundup/category titles and paths while allowing single recipes', () => {
    expect(
      isListicleOrRoundup(
        'Best Easy Weeknight Dinners',
        'https://example.com/weeknight-roundup',
      ),
    ).toBe(true);
    expect(
      isListicleOrRoundup(
        'Quick Healthy Chicken Meals',
        'https://example.com/chicken-meals',
      ),
    ).toBe(true);
    expect(
      isListicleOrRoundup(
        'Easy Dinner Ideas',
        'https://example.com/dinner-stuff',
      ),
    ).toBe(true);
    expect(
      isListicleOrRoundup(
        'What to Make for Dinner Tonight',
        'https://example.com/tonight',
      ),
    ).toBe(true);
    expect(
      isListicleOrRoundup(
        'Chicken',
        'https://example.com/category/chicken',
      ),
    ).toBe(true);
    expect(
      isListicleOrRoundup(
        'Dinner',
        'https://www.allrecipes.com/recipes/17562/dinner/',
      ),
    ).toBe(true);
    expect(
      isListicleOrRoundup(
        'Pasta',
        'https://example.com/recipes/pasta/',
      ),
    ).toBe(true);

    // Single recipes must remain allowed
    expect(
      isListicleOrRoundup(
        '30-Minute Garlic Butter Chicken',
        'https://www.budgetbytes.com/30-minute-garlic-butter-chicken/',
      ),
    ).toBe(false);
    expect(
      isListicleOrRoundup(
        'Easy Chicken Parmesan Recipe',
        'https://www.recipetineats.com/chicken-parmesan/',
      ),
    ).toBe(false);
    expect(
      isListicleOrRoundup(
        'Quick Garlic Butter Salmon',
        'https://example.com/recipes/quick-garlic-butter-salmon/',
      ),
    ).toBe(false);
  });

  it('reads up to 256 KB during enrichment and prunes unverified imageless items when >= 4 verified recipes exist', async () => {
    const padding = '/* css */'.repeat(12_000); // ~108 KB before JSON-LD (> 64 KB)
    const largeRecipeHtml = `
      <html>
        <head>
          <style>${padding}</style>
          <script type="application/ld+json">
            {"@type":"Recipe","name":"Deep Pasta","image":"https://cdn.example.com/deep-pasta.jpg"}
          </script>
        </head>
      </html>
    `;

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('unverified-no-img.example')) {
        return new Response('<html><head><title>Plain Post</title></head></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      if (url.includes('unverified-with-img.example')) {
        return new Response(
          '<html><head><meta property="og:image" content="https://cdn.example.com/og.jpg" /></head></html>',
          { status: 200, headers: { 'Content-Type': 'text/html' } },
        );
      }
      return new Response(largeRecipeHtml, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    });

    const items = [
      {
        title: 'Unverified No Image',
        url: 'https://unverified-no-img.example/post',
        normalizedUrl: 'https://unverified-no-img.example/post',
        domain: 'unverified-no-img.example',
        snippet: 'No schema and no photo',
      },
      {
        title: 'Unverified With Image',
        url: 'https://unverified-with-img.example/post',
        normalizedUrl: 'https://unverified-with-img.example/post',
        domain: 'unverified-with-img.example',
        snippet: 'Has og:image',
      },
      ...[1, 2, 3, 4].map((n) => ({
        title: `Verified Recipe ${n}`,
        url: `https://verified-${n}.example/recipe`,
        normalizedUrl: `https://verified-${n}.example/recipe`,
        domain: `verified-${n}.example`,
        snippet: 'Real recipe',
      })),
    ];

    const enriched = await enrichSearchResults(items, mockFetch);

    // 4 verified + 1 unverified with image kept; unverified imageless dropped
    expect(enriched).toHaveLength(5);
    expect(
      enriched.some((i) => i.domain === 'unverified-no-img.example'),
    ).toBe(false);
    expect(
      enriched.some((i) => i.domain === 'unverified-with-img.example'),
    ).toBe(true);
    expect(enriched[0]?.imageUrl).toBe('https://cdn.example.com/deep-pasta.jpg');
  });

  it('blocks ad, dictionary, encyclopedia, software, and retail/delivery domains and ad redirect URLs', () => {
    const blockedHosts = [
      'www.merriam-webster.com',
      'dictionary.com',
      'www.thesaurus.com',
      'en.wikipedia.org',
      'www.britannica.com',
      'quickbooks.intuit.com',
      'www.intuit.com',
      'www.walmart.com',
      'www.target.com',
      'www.ebay.com',
      'www.etsy.com',
      'www.doordash.com',
      'www.ubereats.com',
      'www.grubhub.com',
      'www.instacart.com',
      'www.googleadservices.com',
      'ad.doubleclick.net',
    ];
    for (const host of blockedHosts) {
      expect(isBlockedRecipeDomain(host)).toBe(true);
    }

    const mapped = mapSearxngResults({
      results: [
        {
          title: 'Sponsored Ad',
          url: 'https://www.google.com/aclick?sa=l&ai=123',
          content: 'Ad click',
        },
        {
          title: 'Redirect Ad',
          url: 'https://tracker.example/click?adurl=https://shop.example',
          content: 'Ad redirect',
        },
        {
          title: 'QuickBooks Accounting',
          url: 'https://quickbooks.intuit.com/pricing/',
          content: 'Software',
        },
        {
          title: 'Garlic Herb Chicken',
          url: 'https://www.recipetineats.com/garlic-herb-chicken/',
          content: 'Real recipe',
        },
      ],
    });
    expect(mapped).toHaveLength(1);
    expect(mapped[0]?.domain).toBe('recipetineats.com');
  });

  it('stops reading upstream HTML early once og:image and Recipe JSON-LD are found', async () => {
    let chunksPulled = 0;
    let streamCancelled = false;
    const encoder = new TextEncoder();
    const chunks = [
      '<html><head><meta property="og:image" content="https://cdn.example.com/fast.jpg" />',
      '<script type="application/ld+json">{"@type":"Recipe","name":"Fast Tacos"}</script></head>',
      '<body>' + 'x'.repeat(200_000) + '</body></html>',
    ];

    const mockFetch = vi.fn<typeof fetch>(async () => {
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (chunksPulled < chunks.length) {
              controller.enqueue(encoder.encode(chunks[chunksPulled]));
              chunksPulled += 1;
            } else {
              controller.close();
            }
          },
          cancel() {
            streamCancelled = true;
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    });

    const enriched = await enrichSearchResults(
      [
        {
          title: 'Fast Tacos',
          url: 'https://fast-blog.example/tacos',
          normalizedUrl: 'https://fast-blog.example/tacos',
          domain: 'fast-blog.example',
          snippet: 'Quick tacos',
        },
      ],
      mockFetch,
    );

    expect(enriched[0]?.imageUrl).toBe('https://cdn.example.com/fast.jpg');
    expect(chunksPulled).toBe(2);
    expect(streamCancelled).toBe(true);
  });

  it('returns raw results immediately when enrichment exceeds fast budget and updates cache in background', async () => {
    process.env.SEARXNG_URL = 'http://searxng.local:8080';

    let resolvePageFetch!: (res: Response) => void;
    const pageFetchPromise = new Promise<Response>((resolve) => {
      resolvePageFetch = resolve;
    });

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('http://searxng.local:8080')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                title: 'Chocolate Cake',
                url: 'https://preppykitchen.com/chocolate-cake/',
                content: 'Moist chocolate cake recipe.',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return pageFetchPromise;
    });

    const initial = await searchRecipes({
      query: 'chocolate cake',
      fastEnrichBudgetMs: 10,
      fetchFn: mockFetch,
    });

    expect(initial.ok).toBe(true);
    if (initial.ok) {
      expect(initial.enriching).toBe(true);
      expect(initial.items).toHaveLength(1);
      expect(initial.items[0]?.imageUrl).toBeUndefined();
    }

    // Complete background enrichment
    resolvePageFetch(
      new Response(
        '<html><head><meta property="og:image" content="https://preppykitchen.com/cake.jpg" /><script type="application/ld+json">{"@type":"Recipe","name":"Chocolate Cake"}</script></head></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      ),
    );
    await new Promise((r) => setTimeout(r, 30));

    const refreshed = await searchRecipes({
      query: 'chocolate cake',
      fetchFn: mockFetch,
    });
    expect(refreshed.ok).toBe(true);
    if (refreshed.ok) {
      expect(refreshed.cached).toBe(true);
      expect(refreshed.enriching).toBe(false);
      expect(refreshed.items[0]?.imageUrl).toBe(
        'https://preppykitchen.com/cake.jpg',
      );
    }
  });

  it('resolves protocol-relative and relative SearXNG image URLs and extracts og:image:secure_url and link[rel=image_src]', () => {
    const mapped = mapSearxngResults({
      results: [
        {
          title: 'Protocol-Relative Soup',
          url: 'https://soups.example/tomato',
          content: 'Warm soup.',
          img_src: '//cdn.soups.example/tomato.jpg',
        },
        {
          title: 'Relative Pasta',
          url: 'https://pasta.example/recipes/creamy-tomato-penne/',
          content: 'Quick penne.',
          thumbnail_src: '/img/penne.webp',
        },
      ],
    });

    expect(mapped).toHaveLength(2);
    expect(mapped[0]?.imageUrl).toBe('https://cdn.soups.example/tomato.jpg');
    expect(mapped[1]?.imageUrl).toBe('https://pasta.example/img/penne.webp');

    const secureOgHtml = `
      <html><head>
        <meta property="og:image:secure_url" content="https://cdn.secure.example/dish.jpg" />
      </head></html>
    `;
    expect(
      extractRecipeMetadataFromHtml(secureOgHtml, 'https://secure.example/dish')
        .imageUrl,
    ).toBe('https://cdn.secure.example/dish.jpg');

    const linkImgHtml = `
      <html><head>
        <link rel="image_src" href="/media/hero.png" />
      </head></html>
    `;
    expect(
      extractRecipeMetadataFromHtml(linkImgHtml, 'https://link.example/post')
        .imageUrl,
    ).toBe('https://link.example/media/hero.png');
  });

  it('updates searchCache progressively mid-flight and avoids duplicate fetches via pageMetaCache', async () => {
    process.env.SEARXNG_URL = 'http://searxng.local:8080';

    let resolveSlowPage!: (res: Response) => void;
    const slowPagePromise = new Promise<Response>((resolve) => {
      resolveSlowPage = resolve;
    });

    let fastPageFetches = 0;
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('http://searxng.local:8080')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                title: 'Fast Brownies',
                url: 'https://fast.example/brownies',
                content: 'Fudgy brownies.',
              },
              {
                title: 'Slow Cookies',
                url: 'https://slow.example/cookies',
                content: 'Chewy cookies.',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('fast.example')) {
        fastPageFetches += 1;
        return new Response(
          '<html><head><meta property="og:image" content="https://fast.example/brownies.jpg" /><script type="application/ld+json">{"@type":"Recipe","name":"Fast Brownies"}</script></head></html>',
          { status: 200, headers: { 'Content-Type': 'text/html' } },
        );
      }
      return slowPagePromise;
    });

    const initial = await searchRecipes({
      query: 'gluten free brownies',
      fastEnrichBudgetMs: 30,
      fetchFn: mockFetch,
    });

    expect(initial.ok).toBe(true);
    if (initial.ok) {
      // Mid-flight: fast item already populated via onProgress while slow item is still enriching
      expect(initial.enriching).toBe(true);
      const fastItem = initial.items.find((i) => i.domain === 'fast.example');
      expect(fastItem?.imageUrl).toBe('https://fast.example/brownies.jpg');
    }

    // Finish slow item
    resolveSlowPage(
      new Response(
        '<html><head><meta property="og:image" content="https://slow.example/cookies.jpg" /></head></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      ),
    );
    await new Promise((r) => setTimeout(r, 30));

    // A refresh search that returns the same fast.example URL should hit pageMetaCache without refetching HTML
    const refreshed = await searchRecipes({
      query: 'gluten free brownies',
      refresh: true,
      fetchFn: mockFetch,
    });
    expect(refreshed.ok).toBe(true);
    expect(fastPageFetches).toBe(1);
    if (refreshed.ok) {
      expect(
        refreshed.items.find((i) => i.domain === 'fast.example')?.imageUrl,
      ).toBe('https://fast.example/brownies.jpg');
    }
  });
});
