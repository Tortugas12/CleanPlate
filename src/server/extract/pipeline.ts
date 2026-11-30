import {
  extractRecipeFromJsonLd,
  stripHtmlToText,
  type ExtractedRecipeDraft,
} from '@/domain/jsonld';
import type { SourceType } from '@/domain/types';
import { lookupTheMealDbById } from '@/server/discover/themealdb';
import { readBoundedText, safeFetch } from '@/server/http/safeFetch';
import {
  extractRecipeWithOllama,
  getOllamaMaxInputChars,
  getOllamaModel,
  type OllamaProgressInfo,
} from './ollama';
import { assertSafePublicUrl } from './ssrf';
import {
  transcribeAudioFile,
  type WhisperProgressInfo,
} from './whisper';
import {
  buildVideoExtractionText,
  downloadVideoAudio,
  extractVideoTextWithYtDlp,
} from './ytdlp';

export { assertSafePublicUrl };

const THEMEALDB_URL_REGEX =
  /^https?:\/\/(?:www\.)?themealdb\.com\/meal\/(\d+)(?:[/?#-].*)?$/i;

const RECIPE_SIGNAL_PATTERNS: RegExp[] = [
  /\b(?:cup|cups|tbsp|tablespoons?|tsp|teaspoons?|oz|ounces?|lb|lbs|pounds?|grams?|kg|ml|liters?|cloves?|pinch)\b/i,
  /\b(?:salt|pepper|butter|olive oil|oil|garlic|flour|sugar|onion|vinegar|broth|stock|cream|milk|egg|eggs|sauce)\b/i,
  /\b(?:bake|roast|simmer|boil|saut[eé]|whisk|brine|marinate|preheat|fry|sear|grill|chop|dice|mince|mix|stir)\b/i,
  /(?:\b\d+\s*(?:degrees|°\s?[fc]|minutes?|mins?|hours?|hrs?)\b|\b(?:ingredients|instructions|directions|step\s*1)\b)/i,
];

/**
 * Anti-hallucination guardrail: returns true only when text (after stripping
 * hashtags, URLs, and emojis) is substantial (>= 120 chars) and contains real
 * recipe markers (measurements, ingredients, or cooking verbs/times).
 */
export function hasRecipeSignals(text: string): boolean {
  if (!text) return false;
  const cleaned = text
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/#[A-Za-z0-9_]+/g, ' ')
    .replace(/\p{Extended_Pictographic}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length < 120) return false;

  let signalCount = 0;
  for (const pattern of RECIPE_SIGNAL_PATTERNS) {
    if (pattern.test(cleaned)) {
      signalCount += 1;
      if (signalCount >= 2) return true;
    }
  }
  return false;
}

export interface ExtractProgressEvent {
  stage:
    | 'fetch'
    | 'audio_download'
    | 'transcribe'
    | 'parse'
    | 'ai_load'
    | 'ai_generate'
    | 'validate';
  percent: number;
  message: string;
  tokensGenerated?: number;
  model?: string;
  elapsedMs: number;
}

export interface ExtractionPipelineOptions {
  onProgress?: (event: ExtractProgressEvent) => void;
  signal?: AbortSignal;
  /** Optional dependency overrides for unit testing */
  extractVideoTextFn?: typeof extractVideoTextWithYtDlp;
  downloadVideoAudioFn?: typeof downloadVideoAudio;
  transcribeAudioFn?: typeof transcribeAudioFile;
  extractWithOllamaFn?: typeof extractRecipeWithOllama;
}

export type ExtractionSourceType = SourceType | 'video_upload';

export type ExtractionResult =
  | {
      status: 'ok';
      extractor:
        | 'jsonld'
        | 'ollama'
        | 'ytdlp+ollama'
        | 'ytdlp+whisper+ollama'
        | 'upload+whisper+ollama'
        | 'themealdb';
      sourceType: ExtractionSourceType;
      sourceUrl: string | null;
      recipe: ExtractedRecipeDraft;
      extractedTranscript?: string;
    }
  | {
      status: 'needs_manual_text';
      sourceType: ExtractionSourceType;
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
  source: ExtractionSourceType;
  fetchMs: number;
  ollamaMs: number;
  totalMs: number;
  model: string;
}): void {
  console.info(
    `[extract] source=${params.source} fetchMs=${params.fetchMs} ollamaMs=${params.ollamaMs} totalMs=${params.totalMs} model=${params.model}`,
  );
}

function computeAiGeneratePercent(tokensGenerated: number): number {
  return 40 + Math.min(52, Math.round(52 * (1 - Math.exp(-tokensGenerated / 450))));
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

export async function runExtractionPipeline(
  input: {
    url?: string;
    rawText?: string;
    fetchFn?: typeof fetch;
  },
  options?: ExtractionPipelineOptions,
): Promise<ExtractionResult> {
  const totalStartedAt = Date.now();
  let modelName = getOllamaModel();

  const extractVideoText =
    options?.extractVideoTextFn ?? extractVideoTextWithYtDlp;
  const downloadAudio = options?.downloadVideoAudioFn ?? downloadVideoAudio;
  const transcribeAudio = options?.transcribeAudioFn ?? transcribeAudioFile;
  const extractWithOllama =
    options?.extractWithOllamaFn ?? extractRecipeWithOllama;

  const emitProgress = (
    event: Omit<ExtractProgressEvent, 'elapsedMs'>,
  ): void => {
    options?.onProgress?.({
      ...event,
      elapsedMs: Date.now() - totalStartedAt,
    });
  };

  const handleOllamaProgress = (info: OllamaProgressInfo) => {
    if (info.phase === 'loading') {
      emitProgress({
        stage: 'ai_load',
        percent: 35,
        message: `Loading local AI model (${info.model}) & reading recipe text…`,
        model: info.model,
      });
    } else {
      emitProgress({
        stage: 'ai_generate',
        percent: computeAiGeneratePercent(info.tokensGenerated),
        message: `Generating recipe with ${info.model} (${info.tokensGenerated} tokens)…`,
        tokensGenerated: info.tokensGenerated,
        model: info.model,
      });
    }
  };

  const handleOllamaValidating = () => {
    emitProgress({
      stage: 'validate',
      percent: 95,
      message: 'Validating ingredients & steps…',
      model: modelName,
    });
  };

  // 1. Raw text / pasted caption directly to Ollama
  if (input.rawText && input.rawText.trim().length > 0) {
    let ollamaMs = 0;
    const recipe = await extractWithOllama(
      input.rawText.trim(),
      null,
      (meta) => {
        ollamaMs = meta.ollamaMs;
        modelName = meta.model;
      },
      {
        onProgress: handleOllamaProgress,
        onValidating: handleOllamaValidating,
        signal: options?.signal,
      },
    );
    emitProgress({
      stage: 'validate',
      percent: 100,
      message: 'Recipe ready to review',
      model: modelName,
    });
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
    emitProgress({
      stage: 'fetch',
      percent: 10,
      message: 'Fetching recipe from TheMealDB…',
    });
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
    emitProgress({
      stage: 'parse',
      percent: 100,
      message: 'Imported structured recipe from TheMealDB',
    });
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

  // 2. Video platforms (YouTube / TikTok / Instagram) -> yt-dlp -> optional Whisper audio fallback -> Ollama
  if (
    sourceType === 'youtube' ||
    sourceType === 'tiktok' ||
    sourceType === 'instagram'
  ) {
    emitProgress({
      stage: 'fetch',
      percent: 10,
      message: 'Resolving video metadata & captions…',
    });
    const fetchStartedAt = Date.now();
    let videoData;
    try {
      videoData = await extractVideoText(safeUrl.toString());
    } catch (err) {
      if (isAbortError(err) || options?.signal?.aborted) {
        throw err;
      }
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

    let transcriptText = videoData.transcript.trim();
    let usedWhisper = false;
    let audioFallbackFailed = false;
    const descriptionHasRecipe = hasRecipeSignals(videoData.description);

    // If captions are missing/sparse AND description lacks recipe signals, fall back to audio download + Whisper
    if (transcriptText.length < 60 && !descriptionHasRecipe) {
      emitProgress({
        stage: 'audio_download',
        percent: 18,
        message: 'No captions found — downloading video audio…',
      });

      let audioDownload: { audioPath: string; cleanup: () => Promise<void> } | null =
        null;
      try {
        audioDownload = await downloadAudio(safeUrl.toString(), {
          signal: options?.signal,
        });

        emitProgress({
          stage: 'transcribe',
          percent: 25,
          message: 'Transcribing spoken recipe with Whisper…',
        });

        const whisperResult = await transcribeAudio(audioDownload.audioPath, {
          signal: options?.signal,
          onProgress: (info: WhisperProgressInfo) => {
            const scaledPercent = Math.min(
              38,
              25 + Math.round((info.percent / 100) * 13),
            );
            emitProgress({
              stage: 'transcribe',
              percent: scaledPercent,
              message: info.message,
            });
          },
        });

        usedWhisper = true;
        transcriptText = whisperResult.text.trim();
      } catch (err) {
        if (isAbortError(err) || options?.signal?.aborted) {
          throw err;
        }
        audioFallbackFailed = true;
        console.warn(
          `[extract/pipeline] Whisper audio fallback failed for ${safeUrl.toString()}:`,
          err instanceof Error ? err.message : String(err),
        );
      } finally {
        if (audioDownload) {
          await audioDownload.cleanup();
        }
      }
    }

    const fetchMs = Date.now() - fetchStartedAt;

    emitProgress({
      stage: 'parse',
      percent: 39,
      message: 'Preparing video caption & transcript…',
    });

    const combined = buildVideoExtractionText(
      {
        title: videoData.title,
        description: videoData.description,
        transcript: transcriptText,
      },
      maxInputChars,
    );

    // Anti-hallucination gate: never send a non-recipe social blurb to Ollama
    const hasUsableSpeech = transcriptText.length >= 30;
    if (
      (!hasUsableSpeech && !descriptionHasRecipe) ||
      combined.trim().length < 60
    ) {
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
        message: audioFallbackFailed
          ? 'This platform blocked automatic audio extraction. Paste the recipe text below, or save the clip and use the Upload Video / Audio tab.'
          : 'This video has no spoken recipe or written ingredients in its description (it may use on-screen text only). Paste the recipe below or use the Upload Video / Audio tab as a backup.',
      };
    }

    let ollamaMs = 0;
    const recipe = await extractWithOllama(
      combined,
      videoData.thumbnailUrl,
      (meta) => {
        ollamaMs = meta.ollamaMs;
        modelName = meta.model;
      },
      {
        onProgress: handleOllamaProgress,
        onValidating: handleOllamaValidating,
        signal: options?.signal,
      },
    );
    emitProgress({
      stage: 'validate',
      percent: 100,
      message: 'Recipe ready to review',
      model: modelName,
    });
    logExtractionTiming({
      source: sourceType,
      fetchMs,
      ollamaMs,
      totalMs: Date.now() - totalStartedAt,
      model: modelName,
    });
    return {
      status: 'ok',
      extractor: usedWhisper ? 'ytdlp+whisper+ollama' : 'ytdlp+ollama',
      sourceType,
      sourceUrl: safeUrl.toString(),
      recipe,
      ...(transcriptText ? { extractedTranscript: transcriptText } : {}),
    };
  }

  // 3. Standard Web URL -> Fetch HTML -> JSON-LD first -> Ollama fallback
  emitProgress({
    stage: 'fetch',
    percent: 10,
    message: 'Fetching recipe page…',
  });
  const fetchStartedAt = Date.now();
  const { response: res, finalUrl } = await safeFetch(safeUrl.toString(), {
    headers: {
      Accept: 'text/html,application/xhtml+xml',
    },
    timeoutMs: 15_000,
    signal: options?.signal,
    fetchFn: input.fetchFn,
    skipInitialValidation: true,
    allowFlareSolverr: true,
  });
  const fetchMs = Date.now() - fetchStartedAt;

  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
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
      sourceUrl: finalUrl.toString(),
      message: `That website returned HTTP ${res.status}. Copy and paste the recipe text below instead.`,
    };
  }

  const html = await readBoundedText(res, 1_500_000);
  emitProgress({
    stage: 'parse',
    percent: 25,
    message: 'Checking structured recipe data…',
  });
  const jsonLdRecipe = extractRecipeFromJsonLd(html);
  if (jsonLdRecipe) {
    emitProgress({
      stage: 'parse',
      percent: 100,
      message: 'Extracted structured recipe via JSON-LD',
    });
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
      sourceUrl: finalUrl.toString(),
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
      sourceUrl: finalUrl.toString(),
      message:
        'Could not read recipe text from that page. Paste the recipe text below.',
    };
  }

  const ogImage = extractOgImage(html);
  let ollamaMs = 0;
  const recipe = await extractWithOllama(
    cleanedText,
    ogImage,
    (meta) => {
      ollamaMs = meta.ollamaMs;
      modelName = meta.model;
    },
    {
      onProgress: handleOllamaProgress,
      onValidating: handleOllamaValidating,
      signal: options?.signal,
    },
  );
  emitProgress({
    stage: 'validate',
    percent: 100,
    message: 'Recipe ready to review',
    model: modelName,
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
    sourceUrl: finalUrl.toString(),
    recipe,
  };
}

/**
 * Transcribes a user-uploaded video/audio file with Whisper and extracts a
 * structured recipe with Ollama, enforcing the anti-hallucination gate.
 */
export async function runUploadedMediaPipeline(
  input: {
    filePath: string;
    filename: string;
    notes?: string;
  },
  options?: ExtractionPipelineOptions,
): Promise<ExtractionResult> {
  const totalStartedAt = Date.now();
  let modelName = getOllamaModel();

  const transcribeAudio = options?.transcribeAudioFn ?? transcribeAudioFile;
  const extractWithOllama =
    options?.extractWithOllamaFn ?? extractRecipeWithOllama;

  const emitProgress = (
    event: Omit<ExtractProgressEvent, 'elapsedMs'>,
  ): void => {
    options?.onProgress?.({
      ...event,
      elapsedMs: Date.now() - totalStartedAt,
    });
  };

  const handleOllamaProgress = (info: OllamaProgressInfo) => {
    if (info.phase === 'loading') {
      emitProgress({
        stage: 'ai_load',
        percent: 35,
        message: `Loading local AI model (${info.model}) & reading transcript…`,
        model: info.model,
      });
    } else {
      emitProgress({
        stage: 'ai_generate',
        percent: computeAiGeneratePercent(info.tokensGenerated),
        message: `Generating recipe with ${info.model} (${info.tokensGenerated} tokens)…`,
        tokensGenerated: info.tokensGenerated,
        model: info.model,
      });
    }
  };

  const handleOllamaValidating = () => {
    emitProgress({
      stage: 'validate',
      percent: 95,
      message: 'Validating ingredients & steps…',
      model: modelName,
    });
  };

  emitProgress({
    stage: 'transcribe',
    percent: 15,
    message: `Transcribing "${input.filename}" with Whisper…`,
  });

  const transcribeStartedAt = Date.now();
  const whisperResult = await transcribeAudio(input.filePath, {
    signal: options?.signal,
    onProgress: (info: WhisperProgressInfo) => {
      const scaledPercent = Math.min(
        38,
        15 + Math.round((info.percent / 100) * 23),
      );
      emitProgress({
        stage: 'transcribe',
        percent: scaledPercent,
        message: info.message,
      });
    },
  });
  const fetchMs = Date.now() - transcribeStartedAt;
  const transcript = whisperResult.text.trim();
  const trimmedNotes = input.notes?.trim() || '';

  // Anti-hallucination gate
  if (transcript.length < 40 && !hasRecipeSignals(trimmedNotes)) {
    logExtractionTiming({
      source: 'video_upload',
      fetchMs,
      ollamaMs: 0,
      totalMs: Date.now() - totalStartedAt,
      model: modelName,
    });
    return {
      status: 'needs_manual_text',
      sourceType: 'video_upload',
      sourceUrl: '',
      message:
        'No spoken recipe was detected in this media file (it may be music-only or use on-screen text). Paste the recipe text below to import it.',
    };
  }

  const maxInputChars = getOllamaMaxInputChars();
  const combined = buildVideoExtractionText(
    {
      title: '',
      description: trimmedNotes,
      transcript,
    },
    maxInputChars,
  );

  let ollamaMs = 0;
  const recipe = await extractWithOllama(
    combined,
    null,
    (meta) => {
      ollamaMs = meta.ollamaMs;
      modelName = meta.model;
    },
    {
      onProgress: handleOllamaProgress,
      onValidating: handleOllamaValidating,
      signal: options?.signal,
    },
  );

  emitProgress({
    stage: 'validate',
    percent: 100,
    message: 'Recipe ready to review',
    model: modelName,
  });

  logExtractionTiming({
    source: 'video_upload',
    fetchMs,
    ollamaMs,
    totalMs: Date.now() - totalStartedAt,
    model: modelName,
  });

  return {
    status: 'ok',
    extractor: 'upload+whisper+ollama',
    sourceType: 'video_upload',
    sourceUrl: null,
    recipe,
    ...(transcript ? { extractedTranscript: transcript } : {}),
  };
}
