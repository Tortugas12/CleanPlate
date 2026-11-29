import { describe, expect, it, vi } from 'vitest';

vi.mock('node:dns/promises', () => ({
  default: {
    lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
  },
}));

import {
  buildVideoExtractionText,
  cleanTranscriptText,
  cleanVttSubtitles,
  fetchTikTokFallback,
  parseTikTokHtmlMeta,
  parseYouTubeWatchPageHtml,
  resolveShortVideoUrl,
} from '@/server/extract/ytdlp';

describe('parseYouTubeWatchPageHtml', () => {
  it('extracts title, shortDescription, and highest-res thumbnail from ytInitialPlayerResponse', () => {
    const html = `
      <html>
        <head><title>YouTube</title></head>
        <body>
          <script>
            var ytInitialPlayerResponse = {"videoDetails":{"title":"Crispy Garlic Chicken","shortDescription":"Ingredients:\\n- 2 lbs chicken thighs\\n- 4 cloves garlic\\nNote: keep {braces}; inside string!","thumbnail":{"thumbnails":[{"url":"https://i.ytimg.com/vi/abc/default.jpg"},{"url":"https://i.ytimg.com/vi/abc/maxresdefault.jpg"}]}},"playabilityStatus":{"status":"OK"}};
          </script>
        </body>
      </html>
    `;

    const result = parseYouTubeWatchPageHtml(html);
    expect(result).toEqual({
      title: 'Crispy Garlic Chicken',
      description:
        'Ingredients:\n- 2 lbs chicken thighs\n- 4 cloves garlic\nNote: keep {braces}; inside string!',
      transcript: '',
      thumbnailUrl: 'https://i.ytimg.com/vi/abc/maxresdefault.jpg',
    });
  });

  it('returns null when ytInitialPlayerResponse is missing', () => {
    expect(
      parseYouTubeWatchPageHtml('<html><body>No player data</body></html>'),
    ).toBeNull();
  });
});

describe('cleanVttSubtitles & cleanTranscriptText', () => {
  it('strips VTT headers, timestamps, tags, and consecutive duplicates', () => {
    const vtt = `WEBVTT
Kind: captions
Language: en

00:00:01.000 --> 00:00:03.000
Heat <c>olive oil</c> in a skillet.

00:00:03.000 --> 00:00:05.000
Heat olive oil in a skillet.

00:00:05.000 --> 00:00:08.000
Add minced garlic and cook 1 minute.
`;
    expect(cleanVttSubtitles(vtt)).toBe(
      'Heat olive oil in a skillet. Add minced garlic and cook 1 minute.',
    );
  });

  it('deduplicates rolling captions, overlapping lines, SRT numbers, and hashtag walls', () => {
    const messy = `1
00:00:00,500 --> 00:00:02,000
Add two tablespoons

2
00:00:02,000 --> 00:00:04,500
Add two tablespoons of olive oil

3
00:00:04,500 --> 00:00:07,000
of olive oil to the hot skillet.
#recipe #easyrecipe #fyp #tiktokfood #viral #cooking
`;
    expect(cleanTranscriptText(messy)).toBe(
      'Add two tablespoons of olive oil to the hot skillet.',
    );
  });

  it('removes standalone hashtag-only lines while keeping recipe text intact', () => {
    const caption = `Creamy Garlic Pasta: boil 8 oz rigatoni, melt 3 tbsp butter, whisk in 1 cup heavy cream. #fyp #pasta #dinner #easyrecipes
#foodtok #viral`;
    expect(cleanTranscriptText(caption)).toBe(
      'Creamy Garlic Pasta: boil 8 oz rigatoni, melt 3 tbsp butter, whisk in 1 cup heavy cream.',
    );
  });
});

describe('resolveShortVideoUrl', () => {
  it('leaves standard non-short URLs unchanged without fetching', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    const url = 'https://www.tiktok.com/@chef/video/7123456789';
    const resolved = await resolveShortVideoUrl(url, mockFetch);
    expect(resolved).toBe(url);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('resolves vm.tiktok.com short links to the canonical video URL', async () => {
    const canonical = 'https://www.tiktok.com/@chef/video/7123456789';
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      url: canonical,
      body: null,
    } as Response);

    const resolved = await resolveShortVideoUrl(
      'https://vm.tiktok.com/ZM12345/',
      mockFetch,
    );
    expect(resolved).toBe(canonical);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe('parseTikTokHtmlMeta & fetchTikTokFallback', () => {
  it('parses og:title, og:description, and og:image regardless of attribute order', () => {
    const html = `
      <html><head>
        <meta content="Garlic Butter Steak Bites" property="og:title" />
        <meta name="description" content="Seared steak bites with 3 tbsp butter, 4 cloves garlic, and fresh parsley." />
        <meta property="og:image" content="https://p16-sign.tiktokcdn-us.com/thumb.jpg" />
      </head></html>
    `;
    expect(parseTikTokHtmlMeta(html)).toEqual({
      title: 'Garlic Butter Steak Bites',
      description:
        'Seared steak bites with 3 tbsp butter, 4 cloves garlic, and fresh parsley.',
      thumbnailUrl: 'https://p16-sign.tiktokcdn-us.com/thumb.jpg',
    });
  });

  it('combines TikTok oEmbed title with HTML og:image and og:description', async () => {
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const target = String(input);
      if (target.includes('/oembed')) {
        return new Response(
          JSON.stringify({
            title: 'One-Pan Honey Garlic Salmon #fyp #viral',
            author_name: 'ChefTest',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        `<html><head>
          <meta property="og:description" content="1 lb salmon, 2 tbsp honey, 3 tbsp soy sauce, 4 cloves minced garlic." />
          <meta property="og:image" content="https://p16-sign.tiktokcdn-us.com/salmon.jpg" />
        </head></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    });

    const result = await fetchTikTokFallback(
      'https://www.tiktok.com/@cheftest/video/123456',
      mockFetch,
    );
    expect(result).toEqual({
      title: 'One-Pan Honey Garlic Salmon',
      description: '1 lb salmon, 2 tbsp honey, 3 tbsp soy sauce, 4 cloves minced garlic.',
      transcript: '',
      thumbnailUrl: 'https://p16-sign.tiktokcdn-us.com/salmon.jpg',
    });
  });

  it('returns null when combined TikTok fallback text is under 30 chars', async () => {
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const target = String(input);
      if (target.includes('/oembed')) {
        return new Response(JSON.stringify({ title: 'Yum!' }), { status: 200 });
      }
      return new Response('<html><head></head></html>', { status: 200 });
    });

    const result = await fetchTikTokFallback(
      'https://www.tiktok.com/@cheftest/video/999',
      mockFetch,
    );
    expect(result).toBeNull();
  });
});

describe('buildVideoExtractionText', () => {
  it('preserves full title and description first before appending transcript up to maxChars', () => {
    const title = 'Crispy Garlic Chicken';
    const description =
      'Ingredients: 2 lbs chicken thighs, 4 cloves garlic, 2 tbsp olive oil, 1 tsp salt.';
    const transcript = 'Start by heating the skillet over medium-high heat. '.repeat(20);

    const combined = buildVideoExtractionText(
      { title, description, transcript },
      220,
    );

    expect(combined.length).toBeLessThanOrEqual(220);
    expect(combined).toContain(`Title: ${title}`);
    expect(combined).toContain(`Description:\n${description}`);
    expect(combined).toContain('Transcript:\nStart by heating the skillet');
  });

  it('omits transcript when title and description already consume the budget', () => {
    const combined = buildVideoExtractionText(
      {
        title: 'Long Recipe',
        description: 'A'.repeat(180),
        transcript: 'Spoken transcript that will not fit in the remaining budget.',
      },
      200,
    );

    expect(combined.length).toBeLessThanOrEqual(200);
    expect(combined).not.toContain('Transcript:');
  });
});

import {
  hasRecipeSignals,
  runExtractionPipeline,
} from '@/server/extract/pipeline';

describe('hasRecipeSignals & Whisper video fallback', () => {
  it('rejects short non-recipe social blurbs and accepts real recipe descriptions', () => {
    expect(
      hasRecipeSignals(
        'My best turkey yet! Happy Thanksgiving my loves. This is a 14 pounder! #turkeyrecipe #thanksgivingfood',
      ),
    ).toBe(false);

    expect(
      hasRecipeSignals(
        'Ingredients: 2 lbs chicken thighs, 4 cloves minced garlic, 2 tbsp olive oil, 1 tsp kosher salt, and 1/2 tsp black pepper. Preheat oven to 400°F and roast for 30 minutes until crispy.',
      ),
    ).toBe(true);
  });

  it('invokes Whisper audio fallback when video has no captions and short blurb, and returns extractedTranscript', async () => {
    const cleanup = vi.fn(async () => undefined);
    const downloadVideoAudioFn = vi.fn(async () => ({
      audioPath: '/tmp/fake-audio.mp3',
      cleanup,
    }));
    const transcribeAudioFn = vi.fn(async () => ({
      text: 'Start with 2 cups flour, 1 cup milk, 2 eggs, and 1 tsp salt. Whisk until smooth and cook on a buttered skillet for 3 minutes per side.',
      engine: 'whisper.cpp' as const,
      model: 'small.en-q5_1',
      durationMs: 420,
    }));
    const extractWithOllamaFn = vi.fn(async () => ({
      title: 'Skillet Pancakes',
      servings: 4,
      prepMinutes: 5,
      cookMinutes: 10,
      ingredients: [
        { id: 'ing-1', quantity: 2, unit: 'cup', name: 'flour', notes: null, aisle: 'Pantry & Dry Goods' },
      ],
      steps: [{ id: 'step-1', order: 1, text: 'Whisk and cook on skillet.' }],
      tags: ['breakfast'],
      notes: null,
      remoteImageUrl: null,
    }));

    const result = await runExtractionPipeline(
      { url: 'https://www.tiktok.com/@chef/video/7123456789' },
      {
        extractVideoTextFn: async () => ({
          title: 'My best breakfast yet!',
          description: 'Happy morning loves! #pancakes #fyp',
          transcript: '',
          thumbnailUrl: null,
        }),
        downloadVideoAudioFn,
        transcribeAudioFn,
        extractWithOllamaFn,
      },
    );

    expect(downloadVideoAudioFn).toHaveBeenCalledTimes(1);
    expect(transcribeAudioFn).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(extractWithOllamaFn).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.extractor).toBe('ytdlp+whisper+ollama');
      expect(result.extractedTranscript).toContain('2 cups flour');
    }
  });

  it('blocks hallucination and returns needs_manual_text when Whisper finds no spoken recipe', async () => {
    const cleanup = vi.fn(async () => undefined);
    const extractWithOllamaFn = vi.fn();

    const result = await runExtractionPipeline(
      { url: 'https://www.tiktok.com/@chef/video/9876543210' },
      {
        extractVideoTextFn: async () => ({
          title: 'My best turkey yet!',
          description: 'Happy Thanksgiving my loves. This is a 14 pounder! #turkeyrecipe',
          transcript: '',
          thumbnailUrl: null,
        }),
        downloadVideoAudioFn: async () => ({
          audioPath: '/tmp/music-only.mp3',
          cleanup,
        }),
        transcribeAudioFn: async () => ({
          text: '',
          engine: 'whisper.cpp' as const,
          model: 'small.en-q5_1',
          durationMs: 250,
        }),
        extractWithOllamaFn,
      },
    );

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(extractWithOllamaFn).not.toHaveBeenCalled();
    expect(result.status).toBe('needs_manual_text');
  });

  it('falls back cleanly to needs_manual_text mentioning Upload Video / Audio when audio download throws', async () => {
    const extractWithOllamaFn = vi.fn();

    const result = await runExtractionPipeline(
      { url: 'https://www.tiktok.com/t/ZP8test123/' },
      {
        extractVideoTextFn: async () => ({
          title: 'Quick dinner clip',
          description: 'So good! #dinner #fyp',
          transcript: '',
          thumbnailUrl: null,
        }),
        downloadVideoAudioFn: async () => {
          throw new Error('yt-dlp audio download exited with code 1: HTTP Error 403');
        },
        extractWithOllamaFn,
      },
    );

    expect(extractWithOllamaFn).not.toHaveBeenCalled();
    expect(result.status).toBe('needs_manual_text');
    if (result.status === 'needs_manual_text') {
      expect(result.message).toMatch(/Upload Video \/ Audio/i);
    }
  });
});
