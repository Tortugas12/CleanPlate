import dns from 'node:dns/promises';
import net from 'node:net';
import {
  extractRecipeFromJsonLd,
  stripHtmlToText,
  type ExtractedRecipeDraft,
} from '@/domain/jsonld';
import type { SourceType } from '@/domain/types';
import { lookupTheMealDbById } from '@/server/discover/themealdb';
import {
  extractRecipeWithOllama,
  OLLAMA_MAX_INPUT_CHARS,
} from './ollama';
import { extractVideoTextWithYtDlp } from './ytdlp';

const THEMEALDB_URL_REGEX =
  /^https?:\/\/(?:www\.)?themealdb\.com\/meal\/(\d+)(?:[/?#-].*)?$/i;

export type ExtractionResult =
  | {
      status: 'ok';
      extractor: 'jsonld' | 'ollama' | 'ytdlp+ollama' | 'themealdb';
      sourceType: SourceType;
      sourceUrl: string | null;
      recipe: ExtractedRecipeDraft;
    }
  | {
      status: 'needs_manual_text';
      sourceType: SourceType;
      sourceUrl: string;
      message: string;
    };

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
  const [a = 0, b = 0] = parts;
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA fc00::/7
  if (lower.startsWith('fe80:')) return true; // link-local
  if (lower.startsWith('::ffff:')) {
    const v4 = lower.slice(7);
    if (net.isIP(v4) === 4) return isPrivateIpv4(v4);
  }
  return false;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Enter a valid http:// or https:// URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// links are supported');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0'
  ) {
    throw new Error('Local or private network URLs are not allowed');
  }

  const ipType = net.isIP(host);
  if (ipType === 4 && isPrivateIpv4(host)) {
    throw new Error('Private IP addresses are not allowed');
  }
  if (ipType === 6 && isPrivateIpv6(host)) {
    throw new Error('Private IPv6 addresses are not allowed');
  }

  if (ipType === 0) {
    try {
      const addresses = await dns.lookup(host, { all: true });
      for (const addr of addresses) {
        if (addr.family === 4 && isPrivateIpv4(addr.address)) {
          throw new Error('Resolved host points to a private network address');
        }
        if (addr.family === 6 && isPrivateIpv6(addr.address)) {
          throw new Error('Resolved host points to a private network address');
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('private network')) {
        throw err;
      }
      throw new Error('Could not resolve host for the provided URL');
    }
  }

  return parsed;
}

export function detectSourceType(url: URL): SourceType {
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'youtu.be'
  ) {
    return 'youtube';
  }
  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
    return 'tiktok';
  }
  if (host === 'instagram.com' || host.endsWith('.instagram.com')) {
    return 'instagram';
  }
  return 'web';
}

function extractOgImage(html: string): string | null {
  const match = html.match(
    /<meta[^>]+(?:property|name)=["']og:image["'][^>]+content=["']([^"']+)["']/i,
  );
  if (match && match[1] && match[1].startsWith('http')) {
    return match[1];
  }
  return null;
}

export async function runExtractionPipeline(input: {
  url?: string;
  rawText?: string;
  fetchFn?: typeof fetch;
}): Promise<ExtractionResult> {
  // 1. Raw text / pasted caption directly to Ollama
  if (input.rawText && input.rawText.trim().length > 0) {
    const recipe = await extractRecipeWithOllama(input.rawText.trim(), null);
    return {
      status: 'ok',
      extractor: 'ollama',
      sourceType: 'manual',
      sourceUrl: input.url?.trim() || null,
      recipe,
    };
  }

  if (!input.url || !input.url.trim()) {
    throw new Error('Provide either a recipe URL or recipe text');
  }

  const trimmedUrl = input.url.trim();
  const mealDbMatch = THEMEALDB_URL_REGEX.exec(trimmedUrl);
  if (mealDbMatch?.[1]) {
    const idMeal = mealDbMatch[1];
    const extracted = await lookupTheMealDbById(
      idMeal,
      input.fetchFn ?? fetch,
    );
    if (!extracted) {
      return {
        status: 'needs_manual_text',
        sourceType: 'web',
        sourceUrl: `https://www.themealdb.com/meal/${idMeal}`,
        message:
          'Could not find that recipe in TheMealDB. Paste the recipe text below instead.',
      };
    }
    return {
      status: 'ok',
      extractor: 'themealdb',
      sourceType: 'web',
      sourceUrl: extracted.sourceUrl,
      recipe: extracted.recipe,
    };
  }

  const safeUrl = await assertSafePublicUrl(trimmedUrl);
  const sourceType = detectSourceType(safeUrl);

  // 2. Video platforms (YouTube / TikTok / Instagram) -> yt-dlp -> Ollama
  if (
    sourceType === 'youtube' ||
    sourceType === 'tiktok' ||
    sourceType === 'instagram'
  ) {
    let videoData;
    try {
      videoData = await extractVideoTextWithYtDlp(safeUrl.toString());
    } catch (err) {
      console.error(
        `[extract/pipeline] video extraction failed for ${safeUrl.toString()}:`,
        err,
      );
      return {
        status: 'needs_manual_text',
        sourceType,
        sourceUrl: safeUrl.toString(),
        message:
          'This platform blocked automatic reading. Paste the video caption or recipe text below.',
      };
    }

    const headerParts = [
      videoData.title ? `Title: ${videoData.title}` : '',
      videoData.description ? `Description:\n${videoData.description}` : '',
    ].filter(Boolean);

    const priorityText = headerParts
      .join('\n\n')
      .slice(0, OLLAMA_MAX_INPUT_CHARS);
    const remainingBudget =
      OLLAMA_MAX_INPUT_CHARS - priorityText.length - (priorityText ? 14 : 0);

    let combined = priorityText;
    if (videoData.transcript && remainingBudget > 40) {
      const transcriptSection = `Transcript:\n${videoData.transcript.slice(0, remainingBudget)}`;
      combined = combined
        ? `${combined}\n\n${transcriptSection}`
        : transcriptSection;
    }

    if (combined.trim().length < 30) {
      return {
        status: 'needs_manual_text',
        sourceType,
        sourceUrl: safeUrl.toString(),
        message:
          'No caption or transcript was available for this video. Paste the video caption or recipe text below.',
      };
    }

    const recipe = await extractRecipeWithOllama(
      combined,
      videoData.thumbnailUrl,
    );
    return {
      status: 'ok',
      extractor: 'ytdlp+ollama',
      sourceType,
      sourceUrl: safeUrl.toString(),
      recipe,
    };
  }

  // 3. Standard Web URL -> Fetch HTML -> JSON-LD first -> Ollama fallback
  const res = await fetch(safeUrl.toString(), {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (compatible; CleanPlate/1.0; +https://github.com/Tortugas12/CleanPlate)',
      Accept: 'text/html,application/xhtml+xml',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    return {
      status: 'needs_manual_text',
      sourceType: 'web',
      sourceUrl: safeUrl.toString(),
      message: `That website returned HTTP ${res.status}. Copy and paste the recipe text below instead.`,
    };
  }

  const html = (await res.text()).slice(0, 1_500_000);
  const jsonLdRecipe = extractRecipeFromJsonLd(html);
  if (jsonLdRecipe) {
    return {
      status: 'ok',
      extractor: 'jsonld',
      sourceType: 'web',
      sourceUrl: safeUrl.toString(),
      recipe: jsonLdRecipe,
    };
  }

  const cleanedText = stripHtmlToText(html);
  if (cleanedText.length < 40) {
    return {
      status: 'needs_manual_text',
      sourceType: 'web',
      sourceUrl: safeUrl.toString(),
      message:
        'Could not read recipe text from that page. Paste the recipe text below.',
    };
  }

  const ogImage = extractOgImage(html);
  const recipe = await extractRecipeWithOllama(cleanedText, ogImage);

  return {
    status: 'ok',
    extractor: 'ollama',
    sourceType: 'web',
    sourceUrl: safeUrl.toString(),
    recipe,
  };
}
