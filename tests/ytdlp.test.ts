import { describe, expect, it } from 'vitest';
import {
  cleanVttSubtitles,
  parseYouTubeWatchPageHtml,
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
    expect(parseYouTubeWatchPageHtml('<html><body>No player data</body></html>')).toBeNull();
  });
});

describe('cleanVttSubtitles', () => {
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
});
