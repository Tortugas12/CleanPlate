import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockRequireAuth } = vi.hoisted(() => ({
  mockRequireAuth: vi.fn(),
}));

vi.mock('@/server/auth', () => ({
  requireAuth: mockRequireAuth,
}));

vi.mock('node:dns/promises', () => ({
  default: {
    lookup: vi.fn(async (host: string) => {
      if (host === 'private-alias.example') {
        return [{ address: '192.168.1.10', family: 4 }];
      }
      return [{ address: '93.184.216.34', family: 4 }];
    }),
  },
}));

import {
  GET,
  getDiscoverCacheDir,
  pruneDiscoverImageCache,
  resetDiscoverImageCacheStateForTests,
} from '@/app/api/discover/image/route';

describe('GET /api/discover/image', () => {
  let tempDir = '';
  const origDataDir = process.env.DATA_DIR;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cleanplate-img-cache-'));
    process.env.DATA_DIR = tempDir;
    resetDiscoverImageCacheStateForTests();
    mockRequireAuth.mockResolvedValue({
      user: { id: 'user-1', householdId: 'hh-1' },
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (origDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = origDataDir;
    }
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('requires authentication', async () => {
    mockRequireAuth.mockResolvedValueOnce({
      error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    });

    const res = await GET(
      new Request('http://localhost/api/discover/image?url=https://example.com/a.jpg'),
    );
    expect(res.status).toBe(401);
  });

  it('blocks private/SSRF URLs', async () => {
    const blockedUrls = [
      'http://127.0.0.1/secret.jpg',
      'http://localhost:8080/internal.png',
      'http://192.168.1.50/photo.webp',
      'http://private-alias.example/photo.jpg',
      'ftp://example.com/photo.jpg',
    ];

    for (const badUrl of blockedUrls) {
      const res = await GET(
        new Request(
          `http://localhost/api/discover/image?url=${encodeURIComponent(badUrl)}`,
        ),
      );
      expect(res.status).toBe(400);
    }
  });

  it('rejects SVG and non-image responses to prevent XSS', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('<svg onload="alert(1)"></svg>', {
        status: 200,
        headers: { 'Content-Type': 'image/svg+xml' },
      }),
    );

    const svgRes = await GET(
      new Request(
        'http://localhost/api/discover/image?url=https://example.com/evil.svg',
      ),
    );
    expect(svgRes.status).toBe(415);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('<html>nope</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    );

    const htmlRes = await GET(
      new Request(
        'http://localhost/api/discover/image?url=https://example.com/page.html',
      ),
    );
    expect(htmlRes.status).toBe(415);
  });

  it('rejects oversized images exceeding 5 MB', async () => {
    const oversized = new Uint8Array(5 * 1024 * 1024 + 10);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(oversized, {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      }),
    );

    const res = await GET(
      new Request(
        'http://localhost/api/discover/image?url=https://example.com/huge.jpg',
      ),
    );
    expect(res.status).toBe(502);
  });

  it('proxies safe raster images, caches them on disk, and serves repeat requests from disk without fetching', async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(bytes, {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg; charset=binary' },
      }),
    );

    const res = await GET(
      new Request(
        'http://localhost/api/discover/image?url=https://example.com/dish.jpg',
      ),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/jpeg');
    expect(res.headers.get('Cache-Control')).toContain('max-age=86400');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');

    const [, init] = fetchSpy.mock.calls[0] ?? [];
    const reqHeaders = init?.headers as Record<string, string>;
    expect(reqHeaders['User-Agent']).toContain('Chrome/131.0.0.0');
    expect(reqHeaders['Accept-Language']).toBe('en-US,en;q=0.9');
    expect(reqHeaders.Referer).toBe('https://example.com/');

    const body = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(body)).toEqual([0xff, 0xd8, 0xff, 0xe0]);

    // Repeat request serves directly from disk cache without calling fetch again
    const cachedRes = await GET(
      new Request(
        'http://localhost/api/discover/image?url=https://example.com/dish.jpg',
      ),
    );
    expect(cachedRes.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const cachedBody = new Uint8Array(await cachedRes.arrayBuffer());
    expect(Array.from(cachedBody)).toEqual([0xff, 0xd8, 0xff, 0xe0]);
  });

  it('retries TheMealDB /preview 404 without /preview suffix', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
      .mockResolvedValueOnce(
        new Response(bytes, {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        }),
      );

    const res = await GET(
      new Request(
        'http://localhost/api/discover/image?url=https://www.themealdb.com/images/media/meals/abc123.jpg/preview',
      ),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[1]?.[0]).toBe(
      'https://www.themealdb.com/images/media/meals/abc123.jpg',
    );
  });

  it('prunes expired and over-cap files from the disk cache', async () => {
    const dir = getDiscoverCacheDir();
    await fs.mkdir(dir, { recursive: true });

    const now = Date.now();
    await fs.writeFile(path.join(dir, 'expired.bin'), Buffer.from([1, 2, 3]));
    await fs.writeFile(
      path.join(dir, 'expired.meta.json'),
      JSON.stringify({ contentType: 'image/jpeg', cachedAt: now - 48 * 3600_000, size: 3 }),
    );
    await fs.writeFile(path.join(dir, 'older.bin'), Buffer.from([1, 2, 3, 4]));
    await fs.writeFile(
      path.join(dir, 'older.meta.json'),
      JSON.stringify({ contentType: 'image/jpeg', cachedAt: now - 5000, size: 4 }),
    );
    await fs.writeFile(path.join(dir, 'newer.bin'), Buffer.from([1, 2, 3, 4]));
    await fs.writeFile(
      path.join(dir, 'newer.meta.json'),
      JSON.stringify({ contentType: 'image/jpeg', cachedAt: now - 1000, size: 4 }),
    );

    await pruneDiscoverImageCache({ maxFiles: 1 });

    const remaining = await fs.readdir(dir);
    expect(remaining.sort()).toEqual(['newer.bin', 'newer.meta.json']);
  });

  it('uses ref origin as Referer and retries once without Referer on upstream 403', async () => {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00]);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('Forbidden', { status: 403 }))
      .mockResolvedValueOnce(
        new Response(jpegBytes, {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        }),
      );

    const res = await GET(
      new Request(
        `http://localhost/api/discover/image?url=${encodeURIComponent(
          'https://cdn.recipes.example/photo.jpg',
        )}&ref=${encodeURIComponent('https://blog.recipes.example/best-cake/')}`,
      ),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/jpeg');
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const firstHeaders = fetchSpy.mock.calls[0]?.[1]?.headers as Record<
      string,
      string
    >;
    expect(firstHeaders.Referer).toBe('https://blog.recipes.example/');

    const secondHeaders = fetchSpy.mock.calls[1]?.[1]?.headers as Record<
      string,
      string
    >;
    expect(secondHeaders.Referer).toBeUndefined();
    expect(secondHeaders['Sec-Fetch-Site']).toBe('none');
  });

  it('sniffs JPEG, PNG, and WebP magic bytes for application/octet-stream while rejecting disguised HTML/SVG with 415', async () => {
    const webpBytes = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, // RIFF
      0x24, 0x00, 0x00, 0x00,
      0x57, 0x45, 0x42, 0x50, // WEBP
    ]);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(webpBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/octet-stream' },
      }),
    );

    const webpRes = await GET(
      new Request(
        'http://localhost/api/discover/image?url=https://example.com/octet-webp.img',
      ),
    );
    expect(webpRes.status).toBe(200);
    expect(webpRes.headers.get('Content-Type')).toBe('image/webp');

    // Disguised HTML served as application/octet-stream must still be rejected with 415
    const disguisedHtml = new TextEncoder().encode('<html><body>not an image</body></html>');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(disguisedHtml, {
        status: 200,
        headers: { 'Content-Type': 'application/octet-stream' },
      }),
    );

    const rejectedRes = await GET(
      new Request(
        'http://localhost/api/discover/image?url=https://example.com/disguised-html.img',
      ),
    );
    expect(rejectedRes.status).toBe(415);
  });

  it('deduplicates concurrent upstream fetches via singleflight', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    let resolveUpstream!: (res: Response) => void;
    const upstreamPromise = new Promise<Response>((resolve) => {
      resolveUpstream = resolve;
    });

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockReturnValueOnce(upstreamPromise);

    const req1 = GET(
      new Request(
        'http://localhost/api/discover/image?url=https://example.com/shared-thumb.png',
      ),
    );
    const req2 = GET(
      new Request(
        'http://localhost/api/discover/image?url=https://example.com/shared-thumb.png',
      ),
    );

    await new Promise((r) => setTimeout(r, 15));
    resolveUpstream(
      new Response(pngBytes, {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      }),
    );

    const [res1, res2] = await Promise.all([req1, req2]);
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
