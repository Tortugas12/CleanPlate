import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { requireAuth } from '@/server/auth';
import { assertSafePublicUrl } from '@/server/extract/ssrf';
import {
  readBoundedBytes,
  safeFetch,
  SafeFetchUrlError,
} from '@/server/http/safeFetch';
import { getDataDir } from '@/server/push';

export const dynamic = 'force-dynamic';

const IMAGE_PROXY_TIMEOUT_MS = 6000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const DISCOVER_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const DISCOVER_CACHE_MAX_BYTES = 250 * 1024 * 1024; // 250 MB
const DISCOVER_CACHE_MAX_FILES = 1000;
const PRUNE_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes

const ALLOWED_RASTER_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
]);

interface CachedImageMeta {
  contentType: string;
  cachedAt: number;
  size: number;
}

let lastPruneAt = 0;
let pruneInFlight: Promise<void> | null = null;

export function getDiscoverCacheDir(): string {
  return path.join(getDataDir(), 'discover-cache');
}

export function resetDiscoverImageCacheStateForTests(): void {
  lastPruneAt = 0;
  pruneInFlight = null;
}

function cachePathsForUrl(urlStr: string): {
  metaPath: string;
  binPath: string;
} {
  const hash = crypto.createHash('sha256').update(urlStr).digest('hex');
  const dir = getDiscoverCacheDir();
  return {
    metaPath: path.join(dir, `${hash}.meta.json`),
    binPath: path.join(dir, `${hash}.bin`),
  };
}

async function readDiskCache(
  urlStr: string,
): Promise<{ bytes: Buffer; contentType: string } | null> {
  const { metaPath, binPath } = cachePathsForUrl(urlStr);
  try {
    const rawMeta = await fs.readFile(/*turbopackIgnore: true*/ metaPath, 'utf8');
    const meta = JSON.parse(rawMeta) as Partial<CachedImageMeta>;
    if (
      typeof meta.contentType !== 'string' ||
      typeof meta.cachedAt !== 'number' ||
      Date.now() - meta.cachedAt > DISCOVER_CACHE_TTL_MS
    ) {
      return null;
    }
    const bytes = await fs.readFile(/*turbopackIgnore: true*/ binPath);
    if (bytes.byteLength === 0) return null;
    return { bytes, contentType: meta.contentType };
  } catch {
    return null;
  }
}

async function writeDiskCache(
  urlStr: string,
  bytes: Uint8Array,
  contentType: string,
): Promise<void> {
  const dir = getDiscoverCacheDir();
  const { metaPath, binPath } = cachePathsForUrl(urlStr);
  try {
    await fs.mkdir(dir, { recursive: true });
    const meta: CachedImageMeta = {
      contentType,
      cachedAt: Date.now(),
      size: bytes.byteLength,
    };
    await fs.writeFile(binPath, Buffer.from(bytes));
    await fs.writeFile(metaPath, JSON.stringify(meta), 'utf8');
  } catch {
    // Cache writes are best-effort; never fail image delivery if disk is read-only
  }
}

export async function pruneDiscoverImageCache(
  options?: {
    maxBytes?: number;
    maxFiles?: number;
    ttlMs?: number;
  },
): Promise<void> {
  const dir = getDiscoverCacheDir();
  const maxBytes = options?.maxBytes ?? DISCOVER_CACHE_MAX_BYTES;
  const maxFiles = options?.maxFiles ?? DISCOVER_CACHE_MAX_FILES;
  const ttlMs = options?.ttlMs ?? DISCOVER_CACHE_TTL_MS;
  const now = Date.now();

  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return;
  }

  const metaFiles = entries.filter((name) => name.endsWith('.meta.json'));
  const validEntries: Array<{
    base: string;
    cachedAt: number;
    size: number;
  }> = [];

  for (const metaName of metaFiles) {
    const base = metaName.slice(0, -'.meta.json'.length);
    const metaPath = path.join(dir, metaName);
    const binPath = path.join(dir, `${base}.bin`);
    try {
      const raw = await fs.readFile(/*turbopackIgnore: true*/ metaPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<CachedImageMeta>;
      const cachedAt = typeof parsed.cachedAt === 'number' ? parsed.cachedAt : 0;
      const size = typeof parsed.size === 'number' ? parsed.size : 0;

      if (now - cachedAt > ttlMs) {
        await Promise.all([
          fs.unlink(metaPath).catch(() => undefined),
          fs.unlink(binPath).catch(() => undefined),
        ]);
      } else {
        validEntries.push({ base, cachedAt, size });
      }
    } catch {
      await Promise.all([
        fs.unlink(metaPath).catch(() => undefined),
        fs.unlink(binPath).catch(() => undefined),
      ]);
    }
  }

  // Enforce maxFiles and maxBytes caps by evicting oldest entries first
  validEntries.sort((a, b) => a.cachedAt - b.cachedAt);
  let totalBytes = validEntries.reduce((sum, item) => sum + item.size, 0);
  let remainingCount = validEntries.length;

  for (const item of validEntries) {
    if (remainingCount <= maxFiles && totalBytes <= maxBytes) break;
    await Promise.all([
      fs.unlink(path.join(dir, `${item.base}.meta.json`)).catch(() => undefined),
      fs.unlink(path.join(dir, `${item.base}.bin`)).catch(() => undefined),
    ]);
    totalBytes -= item.size;
    remainingCount -= 1;
  }
}

function scheduleThrottledPrune(): void {
  const now = Date.now();
  if (pruneInFlight || now - lastPruneAt < PRUNE_INTERVAL_MS) return;
  lastPruneAt = now;
  pruneInFlight = pruneDiscoverImageCache()
    .catch(() => undefined)
    .finally(() => {
      pruneInFlight = null;
    });
}

function isTheMealDbPreviewUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return (
    (host === 'themealdb.com' || host.endsWith('.themealdb.com')) &&
    url.pathname.endsWith('/preview')
  );
}

function buildImageResponse(
  bytes: Uint8Array | Buffer,
  contentType: string,
): NextResponse {
  return new NextResponse(Buffer.from(bytes), {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
      'X-Content-Type-Options': 'nosniff',
    },
  });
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

  const cacheKeyUrl = safeUrl.toString();
  const cached = await readDiskCache(cacheKeyUrl);
  if (cached) {
    return buildImageResponse(cached.bytes, cached.contentType);
  }

  try {
    const fetchHeaders = {
      Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*',
      Referer: `${safeUrl.origin}/`,
    };

    let { response: upstream } = await safeFetch(cacheKeyUrl, {
      method: 'GET',
      headers: fetchHeaders,
      timeoutMs: IMAGE_PROXY_TIMEOUT_MS,
      skipInitialValidation: true,
    });

    // TheMealDB /preview thumbnails occasionally 404; retry once without /preview
    if (!upstream.ok && isTheMealDbPreviewUrl(safeUrl)) {
      await upstream.body?.cancel().catch(() => undefined);
      const fallbackUrl = new URL(safeUrl.toString());
      fallbackUrl.pathname = fallbackUrl.pathname.replace(/\/preview$/, '');
      const retry = await safeFetch(fallbackUrl.toString(), {
        method: 'GET',
        headers: fetchHeaders,
        timeoutMs: IMAGE_PROXY_TIMEOUT_MS,
        skipInitialValidation: true,
      });
      upstream = retry.response;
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

    await writeDiskCache(cacheKeyUrl, bytes, contentType);
    scheduleThrottledPrune();

    return buildImageResponse(bytes, contentType);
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
