import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const YTDLP_MAX_BUFFER = 25 * 1024 * 1024; // 25 MB
const YTDLP_TIMEOUT_MS = 45_000;
const COOKIES_PATH = '/data/cookies.txt';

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

/**
 * Cleans WebVTT subtitle content into deduplicated plain prose.
 */
export function cleanVttSubtitles(vttContent: string): string {
  const lines = vttContent.split(/\r?\n/);
  const cleaned: string[] = [];
  let lastLine = '';

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (
      line === 'WEBVTT' ||
      line.startsWith('Kind:') ||
      line.startsWith('Language:')
    ) {
      continue;
    }
    if (line.includes('-->')) continue;
    if (/^\d+$/.test(line)) continue;

    // Strip VTT inline timing/style tags like <00:01:02.000><c>word</c>
    const stripped = line
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!stripped) continue;
    if (stripped === lastLine) continue;
    lastLine = stripped;
    cleaned.push(stripped);
  }

  return cleaned.join(' ');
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
        ['--dump-json', ...commonArgs, url],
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
      description = (meta.description || '').trim();
      thumbnailUrl =
        typeof meta.thumbnail === 'string' && meta.thumbnail.startsWith('http')
          ? meta.thumbnail
          : null;
      metadataSucceeded = Boolean(title || description);
    } catch (err) {
      logYtDlpError('metadata', url, err);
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
          url,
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
        const text = cleanVttSubtitles(content);
        if (text.length > transcript.length) {
          transcript = text;
        }
      }
    } catch (err) {
      logYtDlpError('subtitles', url, err);
    }

    if (metadataSucceeded || transcript.length > 0) {
      return {
        title,
        description,
        transcript,
        thumbnailUrl,
      };
    }

    // 3. Lightweight YouTube watch-page HTML fallback if yt-dlp failed completely
    const htmlFallback = await fetchYouTubeWatchPageFallback(url);
    if (htmlFallback) {
      return htmlFallback;
    }

    throw new Error('yt-dlp and YouTube HTML fallback returned no video text');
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
