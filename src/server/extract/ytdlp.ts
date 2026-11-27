import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface VideoMetadataResult {
  title: string;
  description: string;
  transcript: string;
  thumbnailUrl: string | null;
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
    if (line === 'WEBVTT' || line.startsWith('Kind:') || line.startsWith('Language:')) {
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

export async function extractVideoTextWithYtDlp(
  url: string,
): Promise<VideoMetadataResult> {
  const prefix = `cp-${crypto.randomUUID()}`;
  const tmpDir = os.tmpdir();
  const outputTemplate = path.join(tmpDir, `${prefix}-%(id)s`);

  try {
    const { stdout } = await execFileAsync(
      'yt-dlp',
      [
        '--dump-json',
        '--skip-download',
        '--no-warnings',
        '--no-playlist',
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
        timeout: 30_000,
        maxBuffer: 10 * 1024 * 1024,
      },
    );

    const firstJsonLine = stdout.trim().split('\n')[0] || '{}';
    const meta = JSON.parse(firstJsonLine) as {
      title?: string;
      description?: string;
      thumbnail?: string;
    };

    // Look for any generated .vtt files matching our prefix
    let transcript = '';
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

    return {
      title: (meta.title || '').trim(),
      description: (meta.description || '').trim(),
      transcript,
      thumbnailUrl:
        typeof meta.thumbnail === 'string' && meta.thumbnail.startsWith('http')
          ? meta.thumbnail
          : null,
    };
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
