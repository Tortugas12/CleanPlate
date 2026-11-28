import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { decodeHtmlEntities } from '@/domain/jsonld';
import { assertSafePublicUrl } from './ssrf';

const execFileAsync = promisify(execFile);

const YTDLP_MAX_BUFFER = 25 * 1024 * 1024; // 25 MB
const YTDLP_TIMEOUT_MS = 45_000;
const COOKIES_PATH = '/data/cookies.txt';
const SHORT_URL_TIMEOUT_MS = 5_000;
const TIKTOK_FALLBACK_TIMEOUT_MS = 6_000;
const TIKTOK_HTML_MAX_BYTES = 64 * 1024;

export interface VideoMetadataResult {
  title: string;
  description: string;
  transcript: string;
  thumbnailUrl: string | null;
}

interface ExecFileErrorLike {
  code?: string | number;
  message?: string;
  stderr?: string | Buffer;
}

function logYtDlpError(stage: string, url: string, err: unknown): void {
  const e = err as ExecFileErrorLike | null;
  const code = e?.code ?? 'unknown';
  const message = e?.message ?? String(err);
  const stderrRaw = e?.stderr;
  const stderr =
    typeof stderrRaw === 'string'
      ? stderrRaw.trim()
      : Buffer.isBuffer(stderrRaw)
        ? stderrRaw.toString('utf8').trim()
        : '';

  console.error(`[yt-dlp:${stage}] failed for ${url}`, {
    code,
    message,
    stderr: stderr.slice(0, 2000),
  });
}

async function resolveCookiesArgs(): Promise<string[]> {
  try {
    await fs.access(COOKIES_PATH);
    return ['--cookies', COOKIES_PATH];
  } catch {
    return [];
  }
}

function buildCommonYtDlpArgs(cookiesArgs: string[]): string[] {
  return [
    '--skip-download',
    '--no-warnings',
    '--no-playlist',
    '--js-runtimes',
    'node',
    '--remote-components',
    'ejs:github',
    '--extractor-args',
    'youtube:player_client=tv_downgraded,web,android_vr',
    ...cookiesArgs,
  ];
}

function stripHashtagNoise(line: string): string {
  // Drop lines that are purely hashtags
  if (/^(?:#[A-Za-z][A-Za-z0-9_]*[\s,]*)+$/.test(line)) {
    return '';
  }

  return line
    // Remove trailing clusters of 2+ hashtags (typical TikTok/IG hashtag walls)
    .replace(/(?:\s+#[A-Za-z][A-Za-z0-9_]*[\s,]*){2,}$/g, '')
    // Remove ubiquitous social discovery hashtags anywhere
    .replace(/\B#(?:fyp|foryou|foryoupage|viral|trending|tiktok|tiktokfood|foodtok)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function removeWordOverlap(previous: string, current: string): string {
  const prevWords = previous.split(/\s+/);
  const currWords = current.split(/\s+/);
  const maxOverlap = Math.min(prevWords.length, currWords.length);

  for (let overlap = maxOverlap; overlap >= 2; overlap--) {
    const prevTail = prevWords.slice(-overlap).join(' ').toLowerCase();
    const currHead = currWords.slice(0, overlap).join(' ').toLowerCase();
    if (prevTail === currHead) {
      return currWords.slice(overlap).join(' ').trim();
    }
  }

  return current;
}

/**
 * Cleans WebVTT/SRT subtitle content or noisy social video descriptions into
 * deduplicated plain prose with timestamps, cue tags, rolling duplicates, and
 * hashtag walls removed.
 */
export function cleanTranscriptText(raw: string): string {
  const lines = raw.split(/\r?\n/);
  const cleaned: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (
      line === 'WEBVTT' ||
      line.startsWith('Kind:') ||
      line.startsWith('Language:') ||
      line.startsWith('NOTE ') ||
      line === 'NOTE'
    ) {
      continue;
    }
    // WebVTT & SRT timestamps
    if (line.includes('-->')) continue;
    // Standalone cue sequence numbers
    if (/^\d+$/.test(line)) continue;

    const withoutTags = decodeHtmlEntities(
      line
        .replace(/<[^>]+>/g, ' ')
        .replace(/\[(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?\]/g, ' '),
    )
      .replace(/\s+/g, ' ')
      .trim();

    const stripped = stripHashtagNoise(withoutTags);
    if (!stripped) continue;

    const last = cleaned[cleaned.length - 1];
    if (!last) {
      cleaned.push(stripped);
      continue;
    }

    if (stripped.toLowerCase() === last.toLowerCase()) {
      continue;
    }

    // Rolling caption line that extends the previous line directly
    if (stripped.toLowerCase().startsWith(last.toLowerCase())) {
      cleaned[cleaned.length - 1] = stripped;
      continue;
    }

    // Previous line already contains the current line at its end
    if (last.toLowerCase().endsWith(stripped.toLowerCase())) {
      continue;
    }

    const remainder = removeWordOverlap(last, stripped);
    if (!remainder) continue;

    cleaned.push(remainder);
  }

  return cleaned.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Cleans WebVTT subtitle content into deduplicated plain prose.
 */
export function cleanVttSubtitles(vttContent: string): string {
  return cleanTranscriptText(vttContent);
}

function extractBalancedJsonObject(
  source: string,
  startBraceIndex: number,
): string | null {
  if (source[startBraceIndex] !== '{') return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startBraceIndex; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(startBraceIndex, i + 1);
      }
    }
  }

  return null;
}

/**
 * Extracts title, description, and thumbnail from YouTube watch-page HTML
 * via the embedded `ytInitialPlayerResponse` JSON object.
 */
export function parseYouTubeWatchPageHtml(
  html: string,
): VideoMetadataResult | null {
  const markerRegex = /ytInitialPlayerResponse\s*=\s*\{/g;
  const match = markerRegex.exec(html);
  if (!match) return null;

  const braceIdx = match.index + match[0].length - 1;
  const jsonSlice = extractBalancedJsonObject(html, braceIdx);
  if (!jsonSlice) return null;

  try {
    const parsed = JSON.parse(jsonSlice) as {
      videoDetails?: {
        title?: string;
        shortDescription?: string;
        thumbnail?: {
          thumbnails?: Array<{ url?: string }>;
        };
      };
    };

    const details = parsed.videoDetails;
    if (!details) return null;

    const title = (details.title || '').trim();
    const description = (details.shortDescription || '').trim();
    if (!title && !description) return null;

    const thumbs = details.thumbnail?.thumbnails ?? [];
    const bestThumb = thumbs[thumbs.length - 1]?.url;

    return {
      title,
      description,
      transcript: '',
      thumbnailUrl:
        typeof bestThumb === 'string' && bestThumb.startsWith('http')
          ? bestThumb
          : null,
    };
  } catch {
    return null;
  }
}

function isYouTubeUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    return (
      host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtu.be'
    );
  } catch {
    return false;
  }
}

function isTikTokUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    return host === 'tiktok.com' || host.endsWith('.tiktok.com');
  } catch {
    return false;
  }
}

function isTikTokShortUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'vm.tiktok.com' || host === 'vt.tiktok.com') {
      return true;
    }
    return (
      (host === 'tiktok.com' || host.endsWith('.tiktok.com')) &&
      parsed.pathname.startsWith('/t/')
    );
  } catch {
    return false;
  }
}

export async function resolveShortVideoUrl(
  url: string,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  if (!isTikTokShortUrl(url)) return url;

  try {
    const safeInitial = await assertSafePublicUrl(url);
    const headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    };

    let res = await fetchFn(safeInitial.toString(), {
      method: 'HEAD',
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(SHORT_URL_TIMEOUT_MS),
    });

    if (res.status === 405 || !res.url || res.url === safeInitial.toString()) {
      await res.body?.cancel().catch(() => undefined);
      res = await fetchFn(safeInitial.toString(), {
        method: 'GET',
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(SHORT_URL_TIMEOUT_MS),
      });
    }
    await res.body?.cancel().catch(() => undefined);

    if (res.url && res.url !== safeInitial.toString()) {
      const safeResolved = await assertSafePublicUrl(res.url);
      return safeResolved.toString();
    }
  } catch (err) {
    console.warn(`[yt-dlp:resolve-short-url] could not resolve ${url}:`, err);
  }

  return url;
}

async function readBoundedResponseText(
  res: Response,
  maxBytes: number,
): Promise<string> {
  if (!res.body) {
    const full = await res.text();
    return full.slice(0, maxBytes);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let result = '';
  let received = 0;

  try {
    while (received < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - received;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      result += decoder.decode(slice, { stream: true });
      received += slice.byteLength;
      if (received >= maxBytes) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  result += decoder.decode();
  return result;
}

function extractMetaContent(html: string, keys: string[]): string | null {
  for (const key of keys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const patterns = [
      new RegExp(
        `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
        'i',
      ),
      new RegExp(
        `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
        'i',
      ),
    ];
    for (const pattern of patterns) {
      const match = pattern.exec(html);
      if (match?.[1]) {
        const decoded = decodeHtmlEntities(match[1]).trim();
        if (decoded) return decoded;
      }
    }
  }
  return null;
}

export function parseTikTokHtmlMeta(html: string): {
  title: string;
  description: string;
  thumbnailUrl: string | null;
} {
  const title = extractMetaContent(html, ['og:title', 'twitter:title']) ?? '';
  const description =
    extractMetaContent(html, ['og:description', 'description']) ?? '';
  const ogImage = extractMetaContent(html, ['og:image', 'twitter:image']);
  const thumbnailUrl =
    ogImage && (ogImage.startsWith('http://') || ogImage.startsWith('https://'))
      ? ogImage
      : null;

  return { title, description, thumbnailUrl };
}

export async function fetchTikTokFallback(
  rawUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<VideoMetadataResult | null> {
  if (!isTikTokUrl(rawUrl)) return null;

  let oembedTitle = '';
  let oembedThumb: string | null = null;
  let metaTitle = '';
  let metaDescription = '';
  let metaThumb: string | null = null;

  // 1. TikTok oEmbed API
  try {
    const oembedUrl = `https://www.tiktok.com/oembed?url=${encodeURIComponent(rawUrl)}`;
    const res = await fetchFn(oembedUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(TIKTOK_FALLBACK_TIMEOUT_MS),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        title?: string;
        author_name?: string;
        thumbnail_url?: string;
      };
      if (typeof data.title === 'string') {
        oembedTitle = cleanTranscriptText(data.title);
      }
      if (
        typeof data.thumbnail_url === 'string' &&
        data.thumbnail_url.startsWith('http')
      ) {
        oembedThumb = data.thumbnail_url;
      }
    }
  } catch (err) {
    console.warn(`[yt-dlp:tiktok-oembed] failed for ${rawUrl}:`, err);
  }

  // 2. Bounded HTML <meta> inspection for og:image & og:description
  try {
    const safeUrl = await assertSafePublicUrl(rawUrl);
    const res = await fetchFn(safeUrl.toString(), {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIKTOK_FALLBACK_TIMEOUT_MS),
    });

    if (res.ok) {
      const html = await readBoundedResponseText(res, TIKTOK_HTML_MAX_BYTES);
      const parsed = parseTikTokHtmlMeta(html);
      metaTitle = cleanTranscriptText(parsed.title);
      metaDescription = cleanTranscriptText(parsed.description);
      metaThumb = parsed.thumbnailUrl;
    } else {
      await res.body?.cancel().catch(() => undefined);
    }
  } catch (err) {
    console.warn(`[yt-dlp:tiktok-meta] failed for ${rawUrl}:`, err);
  }

  const title = oembedTitle || metaTitle;
  const description =
    metaDescription &&
    metaDescription.toLowerCase() !== title.toLowerCase()
      ? metaDescription
      : '';
  const combinedLength = `${title} ${description}`.trim().length;

  if (combinedLength < 30) {
    return null;
  }

  return {
    title,
    description,
    transcript: '',
    thumbnailUrl: metaThumb || oembedThumb,
  };
}

function toYouTubeWatchUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = parsed.pathname.replace(/^\/+/, '').split('/')[0];
      if (id) return `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
    }
    if (parsed.pathname.startsWith('/shorts/')) {
      const id = parsed.pathname.slice('/shorts/'.length).split('/')[0];
      if (id) return `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

async function fetchYouTubeWatchPageFallback(
  rawUrl: string,
): Promise<VideoMetadataResult | null> {
  if (!isYouTubeUrl(rawUrl)) return null;

  const watchUrl = toYouTubeWatchUrl(rawUrl);
  try {
    const res = await fetch(watchUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      console.error(
        `[yt-dlp:html-fallback] YouTube watch page returned HTTP ${res.status} for ${watchUrl}`,
      );
      return null;
    }

    const html = (await res.text()).slice(0, 2_500_000);
    return parseYouTubeWatchPageHtml(html);
  } catch (err) {
    console.error(`[yt-dlp:html-fallback] failed for ${watchUrl}:`, err);
    return null;
  }
}

export async function extractVideoTextWithYtDlp(
  url: string,
): Promise<VideoMetadataResult> {
  const targetUrl = await resolveShortVideoUrl(url);
  const prefix = `cp-${crypto.randomUUID()}`;
  const tmpDir = os.tmpdir();
  const outputTemplate = path.join(tmpDir, `${prefix}-%(id)s`);
  const cookiesArgs = await resolveCookiesArgs();
  const commonArgs = buildCommonYtDlpArgs(cookiesArgs);

  let title = '';
  let description = '';
  let thumbnailUrl: string | null = null;
  let metadataSucceeded = false;

  try {
    // 1. Metadata extraction (--dump-json) isolated from subtitle downloads
    try {
      const { stdout } = await execFileAsync(
        'yt-dlp',
        ['--dump-json', ...commonArgs, targetUrl],
        {
          timeout: YTDLP_TIMEOUT_MS,
          maxBuffer: YTDLP_MAX_BUFFER,
        },
      );

      const firstJsonLine = stdout.trim().split('\n')[0] || '{}';
      const meta = JSON.parse(firstJsonLine) as {
        title?: string;
        description?: string;
        thumbnail?: string;
      };

      title = (meta.title || '').trim();
      description = cleanTranscriptText(meta.description || '');
      thumbnailUrl =
        typeof meta.thumbnail === 'string' && meta.thumbnail.startsWith('http')
          ? meta.thumbnail
          : null;
      metadataSucceeded = Boolean(title || description);
    } catch (err) {
      logYtDlpError('metadata', targetUrl, err);
    }

    // 2. Subtitle download (best-effort; HTTP 429 or missing subs will not fail metadata)
    let transcript = '';
    try {
      await execFileAsync(
        'yt-dlp',
        [
          ...commonArgs,
          '--write-auto-sub',
          '--write-sub',
          '--sub-lang',
          'en',
          '--sub-format',
          'vtt',
          '-o',
          outputTemplate,
          targetUrl,
        ],
        {
          timeout: YTDLP_TIMEOUT_MS,
          maxBuffer: YTDLP_MAX_BUFFER,
        },
      );

      const tmpFiles = await fs.readdir(tmpDir);
      const vttFiles = tmpFiles.filter(
        (f) => f.startsWith(prefix) && f.endsWith('.vtt'),
      );
      for (const vttFile of vttFiles) {
        const content = await fs.readFile(path.join(tmpDir, vttFile), 'utf8');
        const text = cleanTranscriptText(content);
        if (text.length > transcript.length) {
          transcript = text;
        }
      }
    } catch (err) {
      logYtDlpError('subtitles', targetUrl, err);
    }

    const totalTextLen = `${title} ${description} ${transcript}`.trim().length;
    if ((metadataSucceeded || transcript.length > 0) && totalTextLen >= 30) {
      return {
        title,
        description,
        transcript,
        thumbnailUrl,
      };
    }

    // 3. Platform-specific lightweight fallbacks if yt-dlp failed or returned sparse text
    const ytFallback = await fetchYouTubeWatchPageFallback(targetUrl);
    if (ytFallback) {
      return {
        ...ytFallback,
        description: cleanTranscriptText(ytFallback.description),
      };
    }

    const tiktokFallback = await fetchTikTokFallback(targetUrl);
    if (tiktokFallback) {
      return {
        ...tiktokFallback,
        thumbnailUrl: tiktokFallback.thumbnailUrl || thumbnailUrl,
      };
    }

    if (metadataSucceeded || transcript.length > 0) {
      return {
        title,
        description,
        transcript,
        thumbnailUrl,
      };
    }

    throw new Error('yt-dlp and platform fallbacks returned no video text');
  } finally {
    // Clean up all temp subtitle files created by this invocation
    try {
      const tmpFiles = await fs.readdir(tmpDir);
      await Promise.all(
        tmpFiles
          .filter((f) => f.startsWith(prefix))
          .map((f) => fs.unlink(path.join(tmpDir, f)).catch(() => undefined)),
      );
    } catch {
      // ignore cleanup failures
    }
  }
}
