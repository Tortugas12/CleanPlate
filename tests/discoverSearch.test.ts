import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildRecipeSearchQuery,
  decodeDuckDuckGoUrl,
  decodeHtmlEntities,
  isBlockedRecipeDomain,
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

describe('discover search helpers', () => {
  beforeEach(() => {
    resetDiscoverCacheAndPacingForTests();
    delete process.env.SEARXNG_URL;
  });

  afterEach(() => {
    delete process.env.SEARXNG_URL;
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

  it('parses DuckDuckGo HTML fixture, decodes entities, filters blocked domains, and deduplicates normalized URLs', () => {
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
  });

  it('maps SearXNG JSON responses and filters blocked domains', () => {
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

  it('prefers SearXNG when SEARXNG_URL is configured and falls back to DuckDuckGo on error', async () => {
    process.env.SEARXNG_URL = 'http://searxng.local:8080';

    const searxSuccessFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          results: [
            {
              title: 'SearXNG Taco Recipe',
              url: 'https://www.loveandlemons.com/tacos/',
              content: 'Fresh vegetarian tacos.',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const searxOutcome = await searchRecipes({
      query: 'tacos',
      fetchFn: searxSuccessFetch,
    });
    expect(searxOutcome.ok).toBe(true);
    if (searxOutcome.ok) {
      expect(searxOutcome.provider).toBe('searxng');
      expect(searxOutcome.items[0]?.title).toBe('SearXNG Taco Recipe');
    }

    resetDiscoverCacheAndPacingForTests();

    const fallbackFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Server Error', { status: 500 }))
      .mockResolvedValueOnce(new Response(DDG_FIXTURE_HTML, { status: 200 }));

    const fallbackOutcome = await searchRecipes({
      query: 'garlic pasta',
      fetchFn: fallbackFetch,
    });
    expect(fallbackOutcome.ok).toBe(true);
    if (fallbackOutcome.ok) {
      expect(fallbackOutcome.provider).toBe('duckduckgo');
      expect(fallbackOutcome.items).toHaveLength(2);
    }
    expect(fallbackFetch).toHaveBeenCalledTimes(2);
  });
});
