import { z } from 'zod';
import {
  AISLE_CATEGORIES,
  MEAL_CATEGORIES,
  type Ingredient,
  type RecipeStep,
} from '@/domain/types';
import {
  guessAisle,
  splitParentheticalNotes,
  type ExtractedRecipeDraft,
} from '@/domain/jsonld';

export const DEFAULT_OLLAMA_MODEL = 'qwen2.5:3b';
export const DEFAULT_OLLAMA_KEEP_ALIVE = -1;
export const DEFAULT_OLLAMA_MAX_INPUT_CHARS = 6000;
export const DEFAULT_OLLAMA_NUM_PREDICT = 2048;
export const DEFAULT_OLLAMA_STALL_TIMEOUT_MS = 60_000;
export const DEFAULT_OLLAMA_TIMEOUT_MS = 300_000;

const PROGRESS_THROTTLE_MS = 250;
const PROGRESS_TOKEN_STEP = 10;

function parseClampedIntEnv(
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

export function getOllamaBaseUrl(): string {
  return (process.env.OLLAMA_BASE_URL || 'http://cleanplate-ollama:11434')
    .trim()
    .replace(/\/+$/, '');
}

export function getOllamaModel(): string {
  return process.env.OLLAMA_MODEL?.trim() || DEFAULT_OLLAMA_MODEL;
}

export function getOllamaKeepAlive(): string | number {
  const raw = process.env.OLLAMA_KEEP_ALIVE?.trim();
  if (!raw) return DEFAULT_OLLAMA_KEEP_ALIVE;
  if (/^-?\d+$/.test(raw)) return Number(raw);
  return raw;
}

export function getOllamaMaxInputChars(): number {
  return parseClampedIntEnv(
    'OLLAMA_MAX_INPUT_CHARS',
    DEFAULT_OLLAMA_MAX_INPUT_CHARS,
    1500,
    15000,
  );
}

export function getOllamaNumPredict(): number {
  return parseClampedIntEnv(
    'OLLAMA_NUM_PREDICT',
    DEFAULT_OLLAMA_NUM_PREDICT,
    512,
    4096,
  );
}

export function getOllamaStallTimeoutMs(): number {
  return parseClampedIntEnv(
    'OLLAMA_STALL_TIMEOUT_MS',
    DEFAULT_OLLAMA_STALL_TIMEOUT_MS,
    15_000,
    180_000,
  );
}

export function getOllamaTimeoutMs(): number {
  return parseClampedIntEnv(
    'OLLAMA_TIMEOUT_MS',
    DEFAULT_OLLAMA_TIMEOUT_MS,
    15_000,
    600_000,
  );
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function computeDynamicNumCtx(
  messages: OllamaChatMessage[],
  numPredict: number = getOllamaNumPredict(),
): number {
  const overrideRaw = process.env.OLLAMA_NUM_CTX?.trim();
  if (overrideRaw) {
    const parsed = Number.parseInt(overrideRaw, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(8192, Math.max(512, parsed));
    }
  }

  const combinedText = messages.map((m) => m.content).join('\n');
  const needed = estimateTokens(combinedText) + numPredict + 256;

  if (needed <= 2048) return 2048;
  if (needed <= 3072) return 3072;
  if (needed <= 4096) return 4096;
  return 6144;
}

const RECIPE_SYSTEM_PROMPT = `Extract a complete, accurate recipe JSON from the user's text. Ignore ads, sponsorships, personal anecdotes, and filler.
Completeness rules:
- Extract EVERY ingredient mentioned anywhere in the recipe, including oils, butter, salt, pepper, spices, seasonings, sauces, broths, marinades, and garnishes. Do not omit or merge distinct ingredients.
- Put parenthetical prep, temperature, state, or weight remarks (e.g. "(room temperature)", "(250g)", "(diced)", "(softened)") into the ingredient's "notes" field rather than "name".
- Extract EVERY preparation and cooking step in exact chronological order, preserving temperatures, pan sizes, timing cues, and visual doneness cues without summarizing, merging, or omitting details.
Fields:
- title: concise recipe title (string)
- servings: positive number (default 4)
- prepMinutes: integer or null
- cookMinutes: integer or null
- ingredients: [{ quantity: number|null (convert fractions to decimals), unit: string|null (e.g. tsp, tbsp, cup, oz, fl oz, lb, g, kg, ml, L, clove, can, pinch), name: string, notes: string|null, aisle: "Produce"|"Dairy & Eggs"|"Meat & Seafood"|"Bakery"|"Pantry & Dry Goods"|"Spices"|"Frozen"|"Other" }]
- steps: ordered array of clear, complete cooking step strings
- tags: up to 5 short lowercase tags
- mealCategory: one of "breakfast", "lunch", "dinner", "dessert", or null
- notes: short tip or null
Return ONLY valid JSON matching the schema.`;

const RECIPE_JSON_SCHEMA = {
  type: 'object',
  required: ['title', 'servings', 'ingredients', 'steps', 'tags'],
  properties: {
    title: { type: 'string' },
    servings: { type: 'number' },
    prepMinutes: { type: ['integer', 'null'] },
    cookMinutes: { type: ['integer', 'null'] },
    ingredients: {
      type: 'array',
      items: {
        type: 'object',
        required: ['quantity', 'unit', 'name', 'notes', 'aisle'],
        properties: {
          quantity: { type: ['number', 'null'] },
          unit: { type: ['string', 'null'] },
          name: { type: 'string' },
          notes: { type: ['string', 'null'] },
          aisle: { type: 'string', enum: [...AISLE_CATEGORIES] },
        },
      },
    },
    steps: {
      type: 'array',
      items: { type: 'string' },
    },
    tags: {
      type: 'array',
      items: { type: 'string' },
    },
    mealCategory: {
      type: ['string', 'null'],
      enum: [...MEAL_CATEGORIES, null],
    },
    notes: { type: ['string', 'null'] },
  },
};

const ollamaResponseSchema = z.object({
  title: z.string().trim().min(1).max(255),
  servings: z.number().finite().positive().max(200).catch(4),
  prepMinutes: z.number().int().min(0).max(10000).nullable().optional().default(null),
  cookMinutes: z.number().int().min(0).max(10000).nullable().optional().default(null),
  ingredients: z
    .array(
      z.object({
        quantity: z.number().finite().positive().nullable().catch(null),
        unit: z.string().trim().max(40).nullable().catch(null),
        name: z.string().trim().min(1).max(200),
        notes: z.string().trim().max(200).nullable().catch(null),
        aisle: z.string().trim().max(64).optional(),
      }),
    )
    .min(1, 'At least one ingredient is required'),
  steps: z.array(z.string().trim().min(1).max(4000)).min(1, 'At least one step is required'),
  tags: z.array(z.string().trim().min(1).max(50)).max(10).catch([]),
  mealCategory: z.enum(MEAL_CATEGORIES).nullable().optional().catch(null).default(null),
  notes: z.string().trim().max(2000).nullable().optional().default(null),
});

export interface OllamaChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface OllamaProgressInfo {
  phase: 'loading' | 'generating';
  tokensGenerated: number;
  elapsedMs: number;
  model: string;
}

export interface OllamaChatOptions {
  timeoutMs?: number;
  stallTimeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (info: OllamaProgressInfo) => void;
}

export interface OllamaChatResult {
  content: string;
  durationMs: number;
  model: string;
  tokensGenerated: number;
}

interface OllamaStreamChunk {
  message?: { content?: string };
  done?: boolean;
  total_duration?: number;
  load_duration?: number;
  eval_count?: number;
  error?: string;
}

function createAbortError(message = 'Extraction cancelled'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export async function callOllamaChatDetailed(
  messages: OllamaChatMessage[],
  formatSchema: Record<string, unknown> = RECIPE_JSON_SCHEMA,
  timeoutMsOrOptions?: number | OllamaChatOptions,
): Promise<OllamaChatResult> {
  const options: OllamaChatOptions =
    typeof timeoutMsOrOptions === 'number'
      ? { timeoutMs: timeoutMsOrOptions }
      : (timeoutMsOrOptions ?? {});

  const baseUrl = getOllamaBaseUrl();
  const model = getOllamaModel();
  const keepAlive = getOllamaKeepAlive();
  const numPredict = getOllamaNumPredict();
  const numCtx = computeDynamicNumCtx(messages, numPredict);
  const effectiveTimeoutMs = options.timeoutMs ?? getOllamaTimeoutMs();
  const effectiveStallTimeoutMs =
    options.stallTimeoutMs ?? getOllamaStallTimeoutMs();
  const startedAt = Date.now();

  if (options.signal?.aborted) {
    throw createAbortError();
  }

  options.onProgress?.({
    phase: 'loading',
    tokensGenerated: 0,
    elapsedMs: 0,
    model,
  });

  const controller = new AbortController();
  let abortReason: 'none' | 'caller' | 'overall_timeout' | 'stall_timeout' =
    'none';

  const onCallerAbort = () => {
    if (abortReason === 'none') {
      abortReason = 'caller';
      controller.abort();
    }
  };
  options.signal?.addEventListener('abort', onCallerAbort, { once: true });

  const overallTimer = setTimeout(() => {
    if (abortReason === 'none') {
      abortReason = 'overall_timeout';
      controller.abort();
    }
  }, effectiveTimeoutMs);

  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  const resetStallTimer = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      if (abortReason === 'none') {
        abortReason = 'stall_timeout';
        controller.abort();
      }
    }, effectiveStallTimeoutMs);
  };

  resetStallTimer();

  const mapAbortOrNetworkError = (err: unknown): Error => {
    const elapsedMs = Date.now() - startedAt;
    if (abortReason === 'caller') {
      return createAbortError('Extraction cancelled by user');
    }
    if (abortReason === 'stall_timeout') {
      console.error(
        `[ollama] stream stalled for model=${model} after ${elapsedMs}ms (stallTimeout=${effectiveStallTimeoutMs}ms)`,
      );
      return new Error(
        `Local Ollama AI stalled for ${Math.round(effectiveStallTimeoutMs / 1000)}s without generating tokens while running "${model}". Try raising OLLAMA_STALL_TIMEOUT_MS or using a smaller OLLAMA_MODEL.`,
      );
    }
    const isTimeout =
      abortReason === 'overall_timeout' ||
      (err instanceof Error &&
        (err.name === 'TimeoutError' || err.name === 'AbortError'));
    console.error(`[ollama] request failed for model=${model} after ${elapsedMs}ms`, {
      isTimeout,
      name: err instanceof Error ? err.name : 'UnknownError',
      message: err instanceof Error ? err.message : String(err),
    });
    if (isTimeout) {
      return new Error(
        `Local Ollama AI timed out after ${Math.round(effectiveTimeoutMs / 1000)}s while running "${model}". Try setting a smaller OLLAMA_MODEL, lowering OLLAMA_MAX_INPUT_CHARS, or raising OLLAMA_TIMEOUT_MS.`,
      );
    }
    return new Error(
      `Could not reach local Ollama AI at ${baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
    );
  };

  try {
    let res: Response;
    try {
      res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: true,
          think: false,
          keep_alive: keepAlive,
          options: {
            temperature: 0,
            num_ctx: numCtx,
            num_predict: numPredict,
            repeat_penalty: 1.1,
          },
          messages,
          format: formatSchema,
        }),
        signal: controller.signal,
      });
    } catch (err) {
      throw mapAbortOrNetworkError(err);
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error(
        `[ollama] HTTP ${res.status} for model=${model} after ${Date.now() - startedAt}ms: ${errText.slice(0, 500)}`,
      );
      throw new Error(
        `Ollama request failed (${res.status}): ${errText.slice(0, 200) || res.statusText}`,
      );
    }

    let accumulatedContent = '';
    let tokensGenerated = 0;
    let lastEmitAt = 0;
    let lastEmitTokens = 0;
    let totalDurationNs: number | undefined;
    let loadDurationNs: number | undefined;
    let finalEvalCount: number | undefined;

    const processLine = (rawLine: string) => {
      const trimmedLine = rawLine.trim();
      if (!trimmedLine) return;

      let chunk: OllamaStreamChunk;
      try {
        chunk = JSON.parse(trimmedLine) as OllamaStreamChunk;
      } catch {
        return;
      }

      if (chunk.error) {
        throw new Error(`Ollama error: ${chunk.error}`);
      }

      const piece = chunk.message?.content;
      if (typeof piece === 'string' && piece.length > 0) {
        accumulatedContent += piece;
        tokensGenerated += 1;

        const now = Date.now();
        if (
          tokensGenerated === 1 ||
          tokensGenerated - lastEmitTokens >= PROGRESS_TOKEN_STEP ||
          now - lastEmitAt >= PROGRESS_THROTTLE_MS
        ) {
          lastEmitAt = now;
          lastEmitTokens = tokensGenerated;
          options.onProgress?.({
            phase: 'generating',
            tokensGenerated,
            elapsedMs: now - startedAt,
            model,
          });
        }
      }

      if (chunk.done) {
        if (typeof chunk.total_duration === 'number') {
          totalDurationNs = chunk.total_duration;
        }
        if (typeof chunk.load_duration === 'number') {
          loadDurationNs = chunk.load_duration;
        }
        if (typeof chunk.eval_count === 'number') {
          finalEvalCount = chunk.eval_count;
          tokensGenerated = chunk.eval_count;
        }
      }
    };

    if (res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          resetStallTimer();
          if (!value) continue;

          buffer += decoder.decode(value, { stream: true });
          let newlineIdx = buffer.indexOf('\n');
          while (newlineIdx !== -1) {
            const line = buffer.slice(0, newlineIdx);
            buffer = buffer.slice(newlineIdx + 1);
            processLine(line);
            newlineIdx = buffer.indexOf('\n');
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          processLine(buffer);
        }
      } catch (err) {
        await reader.cancel().catch(() => undefined);
        if (err instanceof Error && err.message.startsWith('Ollama error:')) {
          throw err;
        }
        throw mapAbortOrNetworkError(err);
      } finally {
        reader.releaseLock();
      }
    } else {
      const text = await res.text();
      for (const line of text.split(/\r?\n/)) {
        processLine(line);
      }
    }

    const durationMs =
      typeof totalDurationNs === 'number'
        ? Math.round(totalDurationNs / 1_000_000)
        : Date.now() - startedAt;
    const loadDurationMs =
      typeof loadDurationNs === 'number'
        ? Math.round(loadDurationNs / 1_000_000)
        : null;

    console.info(
      `[ollama] completed model=${model} num_ctx=${numCtx} num_predict=${numPredict} duration=${durationMs}ms` +
        (loadDurationMs !== null ? ` load_duration=${loadDurationMs}ms` : '') +
        (typeof finalEvalCount === 'number'
          ? ` eval_tokens=${finalEvalCount}`
          : ` chunks=${tokensGenerated}`),
    );

    const content = accumulatedContent.trim();
    if (!content) {
      console.error(`[ollama] empty response content for model=${model}`);
      throw new Error('Ollama returned an empty response');
    }

    return { content, durationMs, model, tokensGenerated };
  } finally {
    clearTimeout(overallTimer);
    if (stallTimer) clearTimeout(stallTimer);
    options.signal?.removeEventListener('abort', onCallerAbort);
  }
}

export async function callOllamaChat(
  messages: OllamaChatMessage[],
  formatSchema: Record<string, unknown> = RECIPE_JSON_SCHEMA,
  timeoutMsOrOptions?: number | OllamaChatOptions,
): Promise<string> {
  const result = await callOllamaChatDetailed(
    messages,
    formatSchema,
    timeoutMsOrOptions,
  );
  return result.content;
}

function toExtractedDraft(
  parsed: z.infer<typeof ollamaResponseSchema>,
  remoteImageUrl: string | null,
): ExtractedRecipeDraft {
  const ingredients: Ingredient[] = parsed.ingredients.map((item, idx) => {
    const cleaned = splitParentheticalNotes(
      item.name,
      item.notes && item.notes.length > 0 ? item.notes : null,
    );
    const name = cleaned.name || item.name;
    return {
      id: `ing-${idx + 1}`,
      quantity: item.quantity,
      unit: item.unit && item.unit.length > 0 ? item.unit : null,
      name,
      notes: cleaned.notes,
      aisle:
        item.aisle && (AISLE_CATEGORIES as readonly string[]).includes(item.aisle)
          ? item.aisle
          : guessAisle(name),
    };
  });

  const steps: RecipeStep[] = parsed.steps.map((text, idx) => ({
    id: `step-${idx + 1}`,
    order: idx + 1,
    text,
  }));

  const tags = [...parsed.tags];
  if (
    parsed.mealCategory &&
    !tags.some((t) => t.toLowerCase() === parsed.mealCategory)
  ) {
    tags.push(parsed.mealCategory);
  }

  return {
    title: parsed.title,
    servings: parsed.servings,
    prepMinutes: parsed.prepMinutes,
    cookMinutes: parsed.cookMinutes,
    ingredients,
    steps,
    tags: tags.slice(0, 10),
    mealCategory: parsed.mealCategory ?? null,
    notes: parsed.notes,
    remoteImageUrl,
  };
}

export interface ExtractRecipeOllamaOptions {
  onProgress?: (info: OllamaProgressInfo) => void;
  onValidating?: () => void;
  signal?: AbortSignal;
}

export async function extractRecipeWithOllama(
  cleanedSourceText: string,
  remoteImageUrl: string | null = null,
  onTiming?: (meta: { ollamaMs: number; model: string }) => void,
  options?: ExtractRecipeOllamaOptions,
): Promise<ExtractedRecipeDraft> {
  const maxChars = getOllamaMaxInputChars();
  const trimmed = cleanedSourceText.trim().slice(0, maxChars);
  if (trimmed.length < 20) {
    throw new Error('Not enough recipe text found to extract');
  }

  const messages: OllamaChatMessage[] = [
    { role: 'system', content: RECIPE_SYSTEM_PROMPT },
    { role: 'user', content: trimmed },
  ];

  let lastError = 'Invalid JSON structure';
  let totalOllamaMs = 0;
  let lastModel = getOllamaModel();

  // Initial attempt + at most 1 corrective retry with validation feedback
  for (let attempt = 0; attempt < 2; attempt++) {
    const chatResult = await callOllamaChatDetailed(messages, RECIPE_JSON_SCHEMA, {
      onProgress: options?.onProgress,
      signal: options?.signal,
    });
    totalOllamaMs += chatResult.durationMs;
    lastModel = chatResult.model;

    options?.onValidating?.();

    try {
      const json: unknown = JSON.parse(chatResult.content);
      const validated = ollamaResponseSchema.safeParse(json);
      if (validated.success) {
        onTiming?.({ ollamaMs: totalOllamaMs, model: lastModel });
        return toExtractedDraft(validated.data, remoteImageUrl);
      }
      lastError = validated.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ');
      console.error(
        `[ollama] schema validation failed on attempt ${attempt + 1}: ${lastError}`,
      );
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'JSON parse error';
      console.error(
        `[ollama] JSON parse failed on attempt ${attempt + 1}: ${lastError}`,
      );
    }

    messages.push(
      { role: 'assistant', content: chatResult.content },
      {
        role: 'user',
        content: `Your JSON failed validation: ${lastError}. Return corrected JSON matching the schema with at least one ingredient and one step.`,
      },
    );
  }

  onTiming?.({ ollamaMs: totalOllamaMs, model: lastModel });
  throw new Error(`Local AI could not structure this recipe (${lastError})`);
}
