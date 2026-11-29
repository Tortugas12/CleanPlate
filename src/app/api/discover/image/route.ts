import { NextResponse } from 'next/server';
import { requireAuth } from '@/server/auth';
import { assertSafePublicUrl } from '@/server/extract/ssrf';
import {
  readBoundedBytes,
  safeFetch,
  SafeFetchUrlError,
} from '@/server/http/safeFetch';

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
    const { response: upstream } = await safeFetch(safeUrl.toString(), {
      method: 'GET',
      headers: {
        Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*',
        Referer: `${safeUrl.origin}/`,
      },
      timeoutMs: IMAGE_PROXY_TIMEOUT_MS,
    });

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
  } catch (err) {
    if (err instanceof SafeFetchUrlError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json(
      { error: 'Failed to load upstream image' },
      { status: 502 },
    );
  }
}
