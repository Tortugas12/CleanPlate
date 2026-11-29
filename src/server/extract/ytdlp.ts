import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { decodeHtmlEntities } from '@/domain/jsonld';
import { readBoundedText, safeFetch } from '@/server/http/safeFetch';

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

/**
 * Combines video metadata for Ollama extraction, prioritizing the full title
 * and written description (where creators typically list ingredients) before
 * appending cleaned transcript text up to `maxChars`.
 */
export function buildVideoExtractionText(
  videoData: Pick<VideoMetadataResult, 'title' | 'description' | 'transcript'>,
  maxChars: number,
): string {
  const headerParts = [
    videoData.title ? `Title: ${videoData.title}` : '',
    videoData.description ? `Description:\n${videoData.description}` : '',
  ].filter(Boolean);

  const priorityText = headerParts.join('\n\n').slice(0, maxChars);
  const separator = priorityText ? '\n\nTranscript:\n' : 'Transcript:\n';
  const remainingBudget = maxChars - priorityText.length - separator.length;

  if (videoData.transcript && remainingBudget > 40) {
    return `${priorityText}${separator}${videoData.transcript.slice(0, remainingBudget)}`;
  }

  return priorityText;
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
    let { response: res, finalUrl } = await safeFetch(url, {
      method: 'HEAD',
      timeoutMs: SHORT_URL_TIMEOUT_MS,
      fetchFn,
    });
    await res.body?.cancel().catch(() => undefined);

    if (res.status === 405 || finalUrl.toString() === url) {
      const getResult = await safeFetch(url, {
        method: 'GET',
        timeoutMs: SHORT_URL_TIMEOUT_MS,
        fetchFn,
      });
      res = getResult.response;
      finalUrl = getResult.finalUrl;
      await res.body?.cancel().catch(() => undefined);
    }

    return finalUrl.toString();
  } catch (err) {
    console.warn(`[yt-dlp:resolve-short-url] could not resolve ${url}:`, err);
  }

  return url;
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
    const { response: res } = await safeFetch(oembedUrl, {
      headers: { Accept: 'application/json' },
      timeoutMs: TIKTOK_FALLBACK_TIMEOUT_MS,
      fetchFn,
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
    } else {
      await res.body?.cancel().catch(() => undefined);
    }
  } catch (err) {
    console.warn(`[yt-dlp:tiktok-oembed] failed for ${rawUrl}:`, err);
  }

  // 2. Bounded HTML <meta> inspection for og:image & og:description
  try {
    const { response: res } = await safeFetch(rawUrl, {
      headers: {
        Accept: 'text/html,application/xhtml+xml',
      },
      timeoutMs: TIKTOK_FALLBACK_TIMEOUT_MS,
      fetchFn,
    });

    if (res.ok) {
      const html = await readBoundedText(res, TIKTOK_HTML_MAX_BYTES);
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
    const { response: res } = await safeFetch(watchUrl, {
      timeoutMs: 15_000,
    });

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      console.error(
        `[yt-dlp:html-fallback] YouTube watch page returned HTTP ${res.status} for ${watchUrl}`,
      );
      return null;
    }

    const html = await readBoundedText(res, 2_500_000);
    return parseYouTubeWatchPageHtml(html);
  } catch (err) {
    console.error(`[yt-dlp:html-fallback] failed for ${watchUrl}:`, err);
    return null;
  }
}

export async function extractVideoTextWithYtDlp(
  url: string,
): Promise<VideoMetadataResult> {
  const targetUrl = url;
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

    const resolvedTikTokUrl = await resolveShortVideoUrl(targetUrl);
    const tiktokFallback = await fetchTikTokFallback(resolvedTikTokUrl);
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

const DEFAULT_MAX_AUDIO_DURATION_SEC = 900; // 15 minutes
const DEFAULT_MAX_AUDIO_SIZE_MB = 50;
const AUDIO_DOWNLOAD_TIMEOUT_MS = 90_000;

function parseEnvInt(
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export interface DownloadVideoAudioResult {
  audioPath: string;
  cleanup: () => Promise<void>;
}

/**
 * Downloads only the audio track of a video URL using yt-dlp into an isolated
 * temp directory, enforcing duration and file-size guardrails plus AbortSignal
 * cancellation. Passes URLs (including TikTok shortlinks) directly to yt-dlp
 * so its bundled curl_cffi impersonation resolves them natively.
 */
export async function downloadVideoAudio(
  url: string,
  options?: {
    signal?: AbortSignal;
    maxDurationSec?: number;
    maxSizeMb?: number;
  },
): Promise<DownloadVideoAudioResult> {
  if (options?.signal?.aborted) {
    const err = new Error('Audio download cancelled');
    err.name = 'AbortError';
    throw err;
  }

  const maxDurationSec =
    options?.maxDurationSec ??
    parseEnvInt('WHISPER_MAX_DURATION_SEC', DEFAULT_MAX_AUDIO_DURATION_SEC, 30, 3600);
  const maxSizeMb =
    options?.maxSizeMb ??
    parseEnvInt('WHISPER_MAX_AUDIO_MB', DEFAULT_MAX_AUDIO_SIZE_MB, 5, 250);

  const targetUrl = url;
  const cookiesArgs = await resolveCookiesArgs();
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-audio-'));
  const cleanup = async () => {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  };

  const outputTemplate = path.join(workDir, 'audio.%(ext)s');
  const args = [
    '--no-playlist',
    '--no-warnings',
    '-f',
    'bestaudio/best',
    '-x',
    '--audio-format',
    'mp3',
    '--audio-quality',
    '5',
    '--max-filesize',
    `${maxSizeMb}M`,
    '--match-filter',
    `duration <= ${maxDurationSec}`,
    '--js-runtimes',
    'node',
    '--remote-components',
    'ejs:github',
    '--extractor-args',
    'youtube:player_client=tv_downgraded,web,android_vr',
    ...cookiesArgs,
    '-o',
    outputTemplate,
    targetUrl,
  ];

  try {
    await new Promise<void>((resolve, reject) => {
      if (options?.signal?.aborted) {
        const err = new Error('Audio download cancelled');
        err.name = 'AbortError';
        reject(err);
        return;
      }

      const child = spawn('yt-dlp', args, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < 4000) {
          stderr += chunk.toString('utf8');
        }
      });

      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options?.signal?.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve();
      };

      const onAbort = () => {
        child.kill('SIGKILL');
        const err = new Error('Audio download cancelled');
        err.name = 'AbortError';
        finish(err);
      };
      options?.signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(
          new Error(
            `yt-dlp audio download timed out after ${Math.round(AUDIO_DOWNLOAD_TIMEOUT_MS / 1000)}s`,
          ),
        );
      }, AUDIO_DOWNLOAD_TIMEOUT_MS);

      child.on('error', (err: NodeJS.ErrnoException) => {
        finish(
          new Error(
            err.code === 'ENOENT'
              ? 'yt-dlp binary not found for audio download'
              : `yt-dlp audio download failed: ${err.message}`,
          ),
        );
      });

      child.on('close', (code) => {
        if (code === 0) {
          finish();
        } else {
          finish(
            new Error(
              `yt-dlp audio download exited with code ${code ?? 'unknown'}: ${stderr.trim().slice(0, 300)}`,
            ),
          );
        }
      });
    });

    const files = await fs.readdir(workDir);
    const audioFile = files.find(
      (f) => !f.endsWith('.part') && !f.endsWith('.ytdl'),
    );
    if (!audioFile) {
      throw new Error(
        `Video audio could not be downloaded (may exceed ${maxDurationSec}s duration or ${maxSizeMb} MB limit)`,
      );
    }

    return {
      audioPath: path.join(workDir, audioFile),
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
