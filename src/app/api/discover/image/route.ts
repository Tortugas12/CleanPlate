import { NextResponse } from 'next/server';
import { requireAuth } from '@/server/auth';
import { assertSafePublicUrl } from '@/server/extract/ssrf';

export const dynamic = 'force-dynamic';

const IMAGE_PROXY_TIMEOUT_MS = 5000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

const ALLOWED_RASTER_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
]);

async function readBoundedBytes(
  res: Response,
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (!res.body) {
    const arr = new Uint8Array(await res.arrayBuffer());
    if (arr.byteLength === 0 || arr.byteLength > maxBytes) return null;
    return arr;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  }

  if (totalBytes === 0) return null;

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function GET(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const { searchParams } = new URL(request.url);
  const rawUrl = searchParams.get('url')?.trim() ?? '';
  if (!rawUrl) {
    return NextResponse.json({ error: 'Missing image url' }, { status: 400 });
  }

  let safeUrl: URL;
  try {
    safeUrl = await assertSafePublicUrl(rawUrl);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Invalid image URL' },
      { status: 400 },
    );
  }

  try {
    const upstream = await fetch(safeUrl.toString(), {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: `${safeUrl.origin}/`,
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(IMAGE_PROXY_TIMEOUT_MS),
    });

    if (upstream.url && upstream.url !== safeUrl.toString()) {
      try {
        await assertSafePublicUrl(upstream.url);
      } catch {
        await upstream.body?.cancel().catch(() => undefined);
        return NextResponse.json({ error: 'Unsafe redirect target' }, { status: 400 });
      }
    }

    if (!upstream.ok) {
      await upstream.body?.cancel().catch(() => undefined);
      return NextResponse.json(
        { error: 'Upstream image unavailable' },
        { status: 502 },
      );
    }

    const rawContentType = (upstream.headers.get('content-type') || '')
      .split(';')[0]
      ?.trim()
      .toLowerCase();

    if (!rawContentType || !ALLOWED_RASTER_CONTENT_TYPES.has(rawContentType)) {
      await upstream.body?.cancel().catch(() => undefined);
      return NextResponse.json(
        { error: 'Unsupported image media type' },
        { status: 415 },
      );
    }

    const contentType =
      rawContentType === 'image/jpg' ? 'image/jpeg' : rawContentType;

    const bytes = await readBoundedBytes(upstream, MAX_IMAGE_BYTES);
    if (!bytes) {
      return NextResponse.json(
        { error: 'Image missing or exceeds size limit' },
        { status: 502 },
      );
    }

    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return NextResponse.json(
      { error: 'Failed to load upstream image' },
      { status: 502 },
    );
  }
}
