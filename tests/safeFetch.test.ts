import { describe, expect, it, vi } from 'vitest';

vi.mock('node:dns/promises', () => ({
  default: {
    lookup: vi.fn(async (host: string) => {
      if (host === 'private.example') {
        return [{ address: '192.168.1.50', family: 4 }];
      }
      if (host === 'metadata.example') {
        return [{ address: '169.254.169.254', family: 4 }];
      }
      return [{ address: '93.184.216.34', family: 4 }];
    }),
  },
}));

import {
  BROWSER_USER_AGENT,
  DEFAULT_ACCEPT_LANGUAGE,
  readBoundedBytes,
  readBoundedText,
  safeFetch,
  SafeFetchUrlError,
} from '@/server/http/safeFetch';

describe('safeFetch', () => {
  it('sets default browser User-Agent and Accept-Language headers while preserving custom overrides', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response('ok', { status: 200 }),
    );

    const { response, finalUrl } = await safeFetch('https://example.com/recipe', {
      fetchFn: mockFetch,
      headers: { Accept: 'text/html' },
    });

    expect(response.status).toBe(200);
    expect(finalUrl.toString()).toBe('https://example.com/recipe');

    const [, init] = mockFetch.mock.calls[0] ?? [];
    expect(init?.redirect).toBe('manual');
    const headers = init?.headers as Record<string, string>;
    expect(headers['User-Agent']).toBe(BROWSER_USER_AGENT);
    expect(headers['Accept-Language']).toBe(DEFAULT_ACCEPT_LANGUAGE);
    expect(headers.Accept).toBe('text/html');
  });

  it('validates every redirect hop and resolves relative Location headers', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { Location: '/final-recipe' },
        }),
      )
      .mockResolvedValueOnce(new Response('<html>recipe</html>', { status: 200 }));

    const { response, finalUrl } = await safeFetch('https://example.com/start', {
      fetchFn: mockFetch,
    });

    expect(response.status).toBe(200);
    expect(finalUrl.toString()).toBe('https://example.com/final-recipe');
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[1]?.[0]).toBe('https://example.com/final-recipe');
  });

  it('blocks hop-by-hop redirects to private IPs, localhost, or private DNS targets', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: 'http://127.0.0.1:8080/admin' },
      }),
    );

    await expect(
      safeFetch('https://example.com/bounce', { fetchFn: mockFetch }),
    ).rejects.toThrow(SafeFetchUrlError);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const mockDnsRedirect = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(null, {
        status: 301,
        headers: { Location: 'http://private.example/secret' },
      }),
    );

    await expect(
      safeFetch('https://example.com/bounce2', { fetchFn: mockDnsRedirect }),
    ).rejects.toThrow(/private network/i);
    expect(mockDnsRedirect).toHaveBeenCalledTimes(1);
  });

  it('enforces maxRedirects cap', async () => {
    const mockFetch = vi.fn<typeof fetch>(async () => {
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://example.com/loop' },
      });
    });

    await expect(
      safeFetch('https://example.com/loop', {
        fetchFn: mockFetch,
        maxRedirects: 2,
      }),
    ).rejects.toThrow(/Too many redirects/i);
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('retries with impit transport on HTTP 403 and still enforces SSRF redirect checks', async () => {
    const primaryFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));
    const impitFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response('<html>Recipe OK</html>', { status: 200 }),
      );

    const { response } = await safeFetch('https://preppykitchen.com/cake/', {
      fetchFn: primaryFetch,
      impitFetchFn: impitFetch,
      headers: { Accept: 'text/html' },
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<html>Recipe OK</html>');
    expect(primaryFetch).toHaveBeenCalledTimes(1);
    expect(impitFetch).toHaveBeenCalledTimes(1);

    const reqHeaders = primaryFetch.mock.calls[0]?.[1]?.headers as Record<
      string,
      string
    >;
    expect(reqHeaders['Sec-Fetch-Dest']).toBe('document');
    expect(reqHeaders['Sec-Fetch-Mode']).toBe('navigate');
    expect(reqHeaders['Upgrade-Insecure-Requests']).toBe('1');

    // SSRF redirect returned by impit must still be blocked
    const blockedPrimary = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));
    const ssrfImpit = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: 'http://127.0.0.1/secret' },
      }),
    );

    await expect(
      safeFetch('https://example.com/blog', {
        fetchFn: blockedPrimary,
        impitFetchFn: ssrfImpit,
      }),
    ).rejects.toThrow(SafeFetchUrlError);
  });
});

describe('readBoundedText', () => {
  it('stops early and cancels the stream when shouldStopEarly returns true', async () => {
    let chunksPulled = 0;
    let cancelled = false;
    const encoder = new TextEncoder();
    const chunks = [
      '<head><meta property="og:image" content="https://example.com/a.jpg">',
      '</head><body>',
      'huge body content that should never be read',
    ];

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunksPulled < chunks.length) {
          controller.enqueue(encoder.encode(chunks[chunksPulled]));
          chunksPulled += 1;
        } else {
          controller.close();
        }
      },
      cancel() {
        cancelled = true;
      },
    });

    const text = await readBoundedText(
      new Response(stream),
      1024 * 1024,
      (acc) => acc.includes('</head>'),
    );

    expect(text).toContain('</head>');
    expect(text).not.toContain('huge body content');
    expect(chunksPulled).toBe(2);
    expect(cancelled).toBe(true);
  });

  it('truncates cleanly at maxBytes', async () => {
    const text = await readBoundedText(new Response('abcdefghij'), 5);
    expect(text).toBe('abcde');
  });
});

describe('readBoundedBytes', () => {
  it('rejects responses immediately when Content-Length exceeds maxBytes', async () => {
    let readCalled = false;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        readCalled = true;
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });

    const res = new Response(stream, {
      status: 200,
      headers: { 'Content-Length': '999999' },
    });

    const result = await readBoundedBytes(res, 1024);
    expect(result).toBeNull();
    expect(readCalled).toBe(false);
    expect(cancelled).toBe(true);
  });

  it('returns null when streamed body exceeds maxBytes', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(60));
        controller.enqueue(new Uint8Array(60));
        controller.close();
      },
    });

    const result = await readBoundedBytes(new Response(stream), 100);
    expect(result).toBeNull();
  });

  it('returns null for empty body and exact bytes when within limit', async () => {
    expect(await readBoundedBytes(new Response(new Uint8Array(0)), 100)).toBeNull();

    const payload = new Uint8Array([10, 20, 30, 40]);
    const result = await readBoundedBytes(new Response(payload), 100);
    expect(result).not.toBeNull();
    expect(Array.from(result!)).toEqual([10, 20, 30, 40]);
  });
});
