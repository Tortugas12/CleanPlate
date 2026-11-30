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

const IMAGE_PROXY_TIMEOUT_MS = 10000;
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

type UpstreamImageOutcome =
  | { ok: true; bytes: Uint8Array; contentType: string }
  | { ok: false; status: number; error: string };

let lastPruneAt = 0;
let pruneInFlight: Promise<void> | null = null;
const inFlightImageFetches = new Map<string, Promise<UpstreamImageOutcome>>();

export function getDiscoverCacheDir(): string {
  return path.join(getDataDir(), 'discover-cache');
}

export function resetDiscoverImageCacheStateForTests(): void {
  lastPruneAt = 0;
  pruneInFlight = null;
  inFlightImageFetches.clear();
}

export function sniffRasterContentType(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return 'image/webp';
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 && // G
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x38 && // 8
    (bytes[4] === 0x37 || bytes[4] === 0x39) && // 7 or 9
    bytes[5] === 0x61 // a
  ) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 && // f
    bytes[5] === 0x74 && // t
    bytes[6] === 0x79 && // y
    bytes[7] === 0x70 && // p
    bytes[8] === 0x61 && // a
    bytes[9] === 0x76 && // v
    bytes[10] === 0x69 && // i
    (bytes[11] === 0x66 || bytes[11] === 0x73) // f or s
  ) {
    return 'image/avif';
  }
  return null;
}

function resolveRefererHeader(rawRef: string, safeUrl: URL): string {
  if (rawRef) {
    try {
      const parsed = new URL(rawRef);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return `${parsed.origin}/`;
      }
    } catch {
      // fall through to image origin
    }
  }
  return `${safeUrl.origin}/`;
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

async function fetchUpstreamImage(
  safeUrl: URL,
  cacheKeyUrl: string,
  refererHeader: string,
): Promise<UpstreamImageOutcome> {
  try {
    const fetchHeaders = {
      Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*',
      Referer: refererHeader,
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
    } else if (
      upstream.status === 401 ||
      upstream.status === 403 ||
      upstream.status === 404
    ) {
      // Retry once without Referer for CDNs that reject cross-origin or hotlink Referer headers
      await upstream.body?.cancel().catch(() => undefined);
      const retry = await safeFetch(cacheKeyUrl, {
        method: 'GET',
        headers: {
          Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*',
          'Sec-Fetch-Site': 'none',
        },
        timeoutMs: IMAGE_PROXY_TIMEOUT_MS,
        skipInitialValidation: true,
      });
      upstream = retry.response;
    }

    if (!upstream.ok) {
      await upstream.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        status: 502,
        error: 'Upstream image unavailable',
      };
    }

    const rawContentType = (upstream.headers.get('content-type') || '')
      .split(';')[0]
      ?.trim()
      .toLowerCase();

    const needsSniff =
      !rawContentType ||
      rawContentType === 'application/octet-stream' ||
      rawContentType === 'binary/octet-stream';

    if (!needsSniff && !ALLOWED_RASTER_CONTENT_TYPES.has(rawContentType)) {
      await upstream.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        status: 415,
        error: 'Unsupported image media type',
      };
    }

    const bytes = await readBoundedBytes(upstream, MAX_IMAGE_BYTES);
    if (!bytes) {
      return {
        ok: false,
        status: 502,
        error: 'Image missing or exceeds size limit',
      };
    }

    let contentType: string;
    if (needsSniff) {
      const sniffed = sniffRasterContentType(bytes);
      if (!sniffed) {
        return {
          ok: false,
          status: 415,
          error: 'Unsupported image media type',
        };
      }
      contentType = sniffed;
    } else {
      contentType =
        rawContentType === 'image/jpg' ? 'image/jpeg' : rawContentType;
    }

    await writeDiskCache(cacheKeyUrl, bytes, contentType);
    scheduleThrottledPrune();

    return { ok: true, bytes, contentType };
  } catch (err) {
    if (err instanceof SafeFetchUrlError) {
      return { ok: false, status: 400, error: err.message };
    }
    return {
      ok: false,
      status: 502,
      error: 'Failed to load upstream image',
    };
  }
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

  const rawRef = searchParams.get('ref')?.trim() ?? '';
  const refererHeader = resolveRefererHeader(rawRef, safeUrl);

  let inFlight = inFlightImageFetches.get(cacheKeyUrl);
  if (!inFlight) {
    inFlight = fetchUpstreamImage(safeUrl, cacheKeyUrl, refererHeader).finally(
      () => {
        if (inFlightImageFetches.get(cacheKeyUrl) === inFlight) {
          inFlightImageFetches.delete(cacheKeyUrl);
        }
      },
    );
    inFlightImageFetches.set(cacheKeyUrl, inFlight);
  }

  const outcome = await inFlight;
  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.status });
  }
  return buildImageResponse(outcome.bytes, outcome.contentType);
}
