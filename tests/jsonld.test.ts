import { describe, expect, it } from 'vitest';
import {
  extractRecipeFromJsonLd,
  parseIngredientLine,
  parseIsoDurationMinutes,
  stripHtmlToText,
} from '@/domain/jsonld';

describe('parseIsoDurationMinutes', () => {
  it('parses standard ISO-8601 durations', () => {
    expect(parseIsoDurationMinutes('PT15M')).toBe(15);
    expect(parseIsoDurationMinutes('PT1H30M')).toBe(90);
    expect(parseIsoDurationMinutes('P0DT2H5M')).toBe(125);
    expect(parseIsoDurationMinutes('PT90S')).toBe(2);
  });

  it('handles human-readable fallback strings and invalid values', () => {
    expect(parseIsoDurationMinutes('1 hr 20 mins')).toBe(80);
    expect(parseIsoDurationMinutes('')).toBeNull();
    expect(parseIsoDurationMinutes(null)).toBeNull();
  });
});

describe('parseIngredientLine', () => {
  it('parses unicode fractions, mixed numbers, units, and comma notes', () => {
    const ing1 = parseIngredientLine('1 ½ cups all-purpose flour, sifted');
    expect(ing1.quantity).toBe(1.5);
    expect(ing1.unit).toBe('cup');
    expect(ing1.name).toBe('all-purpose flour');
    expect(ing1.notes).toBe('sifted');

    const ing2 = parseIngredientLine('3/4 tbsp olive oil');
    expect(ing2.quantity).toBe(0.75);
    expect(ing2.unit).toBe('tbsp');
    expect(ing2.name).toBe('olive oil');

    const ing3 = parseIngredientLine('2-3 cloves garlic, minced');
    expect(ing3.quantity).toBe(2);
    expect(ing3.unit).toBe('clove');
    expect(ing3.name).toBe('garlic');
    expect(ing3.notes).toBe('minced');
  });

  it('handles unitless items and parentheticals', () => {
    const ing = parseIngredientLine('2 (14 oz) cans crushed tomatoes');
    expect(ing.quantity).toBe(2);
    expect(ing.unit).toBe('can');
    expect(ing.name).toBe('crushed tomatoes');
    expect(ing.notes).toBe('14 oz');

    const unitless = parseIngredientLine('Salt and black pepper to taste');
    expect(unitless.quantity).toBeNull();
    expect(unitless.unit).toBeNull();
    expect(unitless.name).toBe('Salt and black pepper to taste');
  });
});

describe('extractRecipeFromJsonLd', () => {
  it('extracts Recipe inside @graph with HowToSection and ISO durations', () => {
    const html = `
      <html>
        <head>
          <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@graph": [
              { "@type": "WebPage", "name": "Blog" },
              {
                "@type": ["Recipe"],
                "name": "Weeknight Lemon Pasta &amp; Peas",
                "recipeYield": ["4 servings"],
                "prepTime": "PT10M",
                "cookTime": "PT15M",
                "image": { "@type": "ImageObject", "url": "https://cdn.example.com/pasta.jpg" },
                "recipeCategory": "Dinner",
                "keywords": "pasta, quick, vegetarian",
                "recipeIngredient": [
                  "1 lb spaghetti",
                  "2 tbsp unsalted butter",
                  "1/2 cup parmesan cheese, grated"
                ],
                "recipeInstructions": [
                  {
                    "@type": "HowToSection",
                    "name": "Cook Pasta",
                    "itemListElement": [
                      { "@type": "HowToStep", "text": "Boil salted water and cook pasta for 10 minutes." },
                      { "@type": "HowToStep", "text": "Reserve 1 cup pasta water before draining." }
                    ]
                  },
                  { "@type": "HowToStep", "text": "Toss pasta with butter, lemon, and parmesan." }
                ]
              }
            ]
          }
          </script>
        </head>
      </html>
    `;

    const result = extractRecipeFromJsonLd(html);
    expect(result).not.toBeNull();
    expect(result?.title).toBe('Weeknight Lemon Pasta & Peas');
    expect(result?.servings).toBe(4);
    expect(result?.prepMinutes).toBe(10);
    expect(result?.cookMinutes).toBe(15);
    expect(result?.remoteImageUrl).toBe('https://cdn.example.com/pasta.jpg');
    expect(result?.ingredients).toHaveLength(3);
    expect(result?.ingredients[0]).toMatchObject({
      quantity: 1,
      unit: 'lb',
      name: 'spaghetti',
    });
    expect(result?.steps).toHaveLength(3);
    expect(result?.steps[0]?.order).toBe(1);
    expect(result?.tags).toContain('Dinner');
    expect(result?.tags).toContain('pasta');
  });

  it('safely ignores malformed JSON-LD scripts and returns null when no recipe exists', () => {
    const html = `
      <script type="application/ld+json">{ invalid json here</script>
      <script type="application/ld+json">{"@type": "Article", "headline": "Not a recipe"}</script>
    `;
    expect(extractRecipeFromJsonLd(html)).toBeNull();
  });
});

describe('stripHtmlToText', () => {
  it('strips scripts, styles, nav, and footer boilerplate', () => {
    const html = `
      <nav>Home | About</nav>
      <style>.x { color: red; }</style>
      <script>alert("hi")</script>
      <main><h1>Chili</h1><p>Simmer 30 minutes.</p></main>
      <footer>Copyright 2026</footer>
    `;
    const text = stripHtmlToText(html);
    expect(text).toContain('Chili');
    expect(text).toContain('Simmer 30 minutes.');
    expect(text).not.toContain('Home | About');
    expect(text).not.toContain('alert');
    expect(text).not.toContain('Copyright');
  });
});
