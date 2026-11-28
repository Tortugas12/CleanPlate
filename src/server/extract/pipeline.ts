import {
  extractRecipeFromJsonLd,
  stripHtmlToText,
  type ExtractedRecipeDraft,
} from '@/domain/jsonld';
import type { SourceType } from '@/domain/types';
import { lookupTheMealDbById } from '@/server/discover/themealdb';
import {
  extractRecipeWithOllama,
  getOllamaMaxInputChars,
  getOllamaModel,
} from './ollama';
import { assertSafePublicUrl } from './ssrf';
import { extractVideoTextWithYtDlp } from './ytdlp';

export { assertSafePublicUrl };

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

function logExtractionTiming(params: {
  source: SourceType;
  fetchMs: number;
  ollamaMs: number;
  totalMs: number;
  model: string;
}): void {
  console.info(
    `[extract] source=${params.source} fetchMs=${params.fetchMs} ollamaMs=${params.ollamaMs} totalMs=${params.totalMs} model=${params.model}`,
  );
}

export async function runExtractionPipeline(input: {
  url?: string;
  rawText?: string;
  fetchFn?: typeof fetch;
}): Promise<ExtractionResult> {
  const totalStartedAt = Date.now();
  let modelName = getOllamaModel();

  // 1. Raw text / pasted caption directly to Ollama
  if (input.rawText && input.rawText.trim().length > 0) {
    let ollamaMs = 0;
    const recipe = await extractRecipeWithOllama(
      input.rawText.trim(),
      null,
      (meta) => {
        ollamaMs = meta.ollamaMs;
        modelName = meta.model;
      },
    );
    logExtractionTiming({
      source: 'manual',
      fetchMs: 0,
      ollamaMs,
      totalMs: Date.now() - totalStartedAt,
      model: modelName,
    });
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
    const fetchStartedAt = Date.now();
    const idMeal = mealDbMatch[1];
    const extracted = await lookupTheMealDbById(
      idMeal,
      input.fetchFn ?? fetch,
    );
    const fetchMs = Date.now() - fetchStartedAt;
    logExtractionTiming({
      source: 'web',
      fetchMs,
      ollamaMs: 0,
      totalMs: Date.now() - totalStartedAt,
      model: 'themealdb',
    });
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
  const maxInputChars = getOllamaMaxInputChars();

  // 2. Video platforms (YouTube / TikTok / Instagram) -> yt-dlp -> Ollama
  if (
    sourceType === 'youtube' ||
    sourceType === 'tiktok' ||
    sourceType === 'instagram'
  ) {
    const fetchStartedAt = Date.now();
    let videoData;
    try {
      videoData = await extractVideoTextWithYtDlp(safeUrl.toString());
    } catch (err) {
      console.error(
        `[extract/pipeline] video extraction failed for ${safeUrl.toString()}:`,
        err,
      );
      logExtractionTiming({
        source: sourceType,
        fetchMs: Date.now() - fetchStartedAt,
        ollamaMs: 0,
        totalMs: Date.now() - totalStartedAt,
        model: modelName,
      });
      return {
        status: 'needs_manual_text',
        sourceType,
        sourceUrl: safeUrl.toString(),
        message:
          'This platform blocked automatic reading. Paste the video caption or recipe text below.',
      };
    }
    const fetchMs = Date.now() - fetchStartedAt;

    const headerParts = [
      videoData.title ? `Title: ${videoData.title}` : '',
      videoData.description ? `Description:\n${videoData.description}` : '',
    ].filter(Boolean);

    const priorityText = headerParts.join('\n\n').slice(0, maxInputChars);
    const remainingBudget =
      maxInputChars - priorityText.length - (priorityText ? 14 : 0);

    let combined = priorityText;
    if (videoData.transcript && remainingBudget > 40) {
      const transcriptSection = `Transcript:\n${videoData.transcript.slice(0, remainingBudget)}`;
      combined = combined
        ? `${combined}\n\n${transcriptSection}`
        : transcriptSection;
    }

    if (combined.trim().length < 30) {
      logExtractionTiming({
        source: sourceType,
        fetchMs,
        ollamaMs: 0,
        totalMs: Date.now() - totalStartedAt,
        model: modelName,
      });
      return {
        status: 'needs_manual_text',
        sourceType,
        sourceUrl: safeUrl.toString(),
        message:
          'No caption or transcript was available for this video. Paste the video caption or recipe text below.',
      };
    }

    let ollamaMs = 0;
    const recipe = await extractRecipeWithOllama(
      combined,
      videoData.thumbnailUrl,
      (meta) => {
        ollamaMs = meta.ollamaMs;
        modelName = meta.model;
      },
    );
    logExtractionTiming({
      source: sourceType,
      fetchMs,
      ollamaMs,
      totalMs: Date.now() - totalStartedAt,
      model: modelName,
    });
    return {
      status: 'ok',
      extractor: 'ytdlp+ollama',
      sourceType,
      sourceUrl: safeUrl.toString(),
      recipe,
    };
  }

  // 3. Standard Web URL -> Fetch HTML -> JSON-LD first -> Ollama fallback
  const fetchStartedAt = Date.now();
  const fetchFn = input.fetchFn ?? fetch;
  const res = await fetchFn(safeUrl.toString(), {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (compatible; CleanPlate/1.0; +https://github.com/Tortugas12/CleanPlate)',
      Accept: 'text/html,application/xhtml+xml',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(15_000),
  });
  const fetchMs = Date.now() - fetchStartedAt;

  if (!res.ok) {
    logExtractionTiming({
      source: 'web',
      fetchMs,
      ollamaMs: 0,
      totalMs: Date.now() - totalStartedAt,
      model: modelName,
    });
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
    logExtractionTiming({
      source: 'web',
      fetchMs,
      ollamaMs: 0,
      totalMs: Date.now() - totalStartedAt,
      model: 'jsonld',
    });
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
    logExtractionTiming({
      source: 'web',
      fetchMs,
      ollamaMs: 0,
      totalMs: Date.now() - totalStartedAt,
      model: modelName,
    });
    return {
      status: 'needs_manual_text',
      sourceType: 'web',
      sourceUrl: safeUrl.toString(),
      message:
        'Could not read recipe text from that page. Paste the recipe text below.',
    };
  }

  const ogImage = extractOgImage(html);
  let ollamaMs = 0;
  const recipe = await extractRecipeWithOllama(cleanedText, ogImage, (meta) => {
    ollamaMs = meta.ollamaMs;
    modelName = meta.model;
  });
  logExtractionTiming({
    source: 'web',
    fetchMs,
    ollamaMs,
    totalMs: Date.now() - totalStartedAt,
    model: modelName,
  });

  return {
    status: 'ok',
    extractor: 'ollama',
    sourceType: 'web',
    sourceUrl: safeUrl.toString(),
    recipe,
  };
}
