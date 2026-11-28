import { z } from 'zod';
import {
  AISLE_CATEGORIES,
  type Ingredient,
  type RecipeStep,
} from '@/domain/types';
import { guessAisle, type ExtractedRecipeDraft } from '@/domain/jsonld';

export const DEFAULT_OLLAMA_MODEL = 'qwen2.5:1.5b';
export const DEFAULT_OLLAMA_KEEP_ALIVE = -1;
export const DEFAULT_OLLAMA_MAX_INPUT_CHARS = 3500;
export const DEFAULT_OLLAMA_NUM_PREDICT = 1024;
export const DEFAULT_OLLAMA_TIMEOUT_MS = 180_000;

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
    1000,
    12000,
  );
}

export function getOllamaNumPredict(): number {
  return parseClampedIntEnv(
    'OLLAMA_NUM_PREDICT',
    DEFAULT_OLLAMA_NUM_PREDICT,
    256,
    4096,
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
  return 4096;
}

const RECIPE_SYSTEM_PROMPT = `Extract a clean recipe JSON from the user's text. Ignore ads, sponsorships, and filler.
Fields:
- title: concise recipe title (string)
- servings: positive number (default 4)
- prepMinutes: integer or null
- cookMinutes: integer or null
- ingredients: [{ quantity: number|null (convert fractions to decimals), unit: string|null (e.g. tsp, tbsp, cup, oz, fl oz, lb, g, kg, ml, L, clove, can, pinch), name: string, notes: string|null, aisle: "Produce"|"Dairy & Eggs"|"Meat & Seafood"|"Bakery"|"Pantry & Dry Goods"|"Spices"|"Frozen"|"Other" }]
- steps: ordered array of clear, concise cooking step strings
- tags: up to 5 short lowercase tags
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
  notes: z.string().trim().max(2000).nullable().optional().default(null),
});

export interface OllamaChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface OllamaChatResult {
  content: string;
  durationMs: number;
  model: string;
}

interface OllamaChatResponse {
  message?: { content?: string };
  total_duration?: number;
  load_duration?: number;
  eval_count?: number;
}

export async function callOllamaChatDetailed(
  messages: OllamaChatMessage[],
  formatSchema: Record<string, unknown> = RECIPE_JSON_SCHEMA,
  timeoutMs?: number,
): Promise<OllamaChatResult> {
  const baseUrl = getOllamaBaseUrl();
  const model = getOllamaModel();
  const keepAlive = getOllamaKeepAlive();
  const numPredict = getOllamaNumPredict();
  const numCtx = computeDynamicNumCtx(messages, numPredict);
  const effectiveTimeoutMs = timeoutMs ?? getOllamaTimeoutMs();
  const startedAt = Date.now();

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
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
      signal: AbortSignal.timeout(effectiveTimeoutMs),
    });
  } catch (err) {
    const elapsedMs = Date.now() - startedAt;
    const isTimeout =
      err instanceof Error &&
      (err.name === 'TimeoutError' || err.name === 'AbortError');
    console.error(`[ollama] request failed for model=${model} after ${elapsedMs}ms`, {
      isTimeout,
      name: err instanceof Error ? err.name : 'UnknownError',
      message: err instanceof Error ? err.message : String(err),
    });
    if (isTimeout) {
      throw new Error(
        `Local Ollama AI timed out after ${Math.round(effectiveTimeoutMs / 1000)}s while running "${model}". Try setting a smaller OLLAMA_MODEL (e.g. qwen2.5:1.5b), lowering OLLAMA_MAX_INPUT_CHARS, or raising OLLAMA_TIMEOUT_MS.`,
      );
    }
    throw new Error(
      `Could not reach local Ollama AI at ${baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
    );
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

  const data = (await res.json()) as OllamaChatResponse;
  const durationMs =
    typeof data.total_duration === 'number'
      ? Math.round(data.total_duration / 1_000_000)
      : Date.now() - startedAt;
  const loadDurationMs =
    typeof data.load_duration === 'number'
      ? Math.round(data.load_duration / 1_000_000)
      : null;

  console.info(
    `[ollama] completed model=${model} num_ctx=${numCtx} num_predict=${numPredict} duration=${durationMs}ms` +
      (loadDurationMs !== null ? ` load_duration=${loadDurationMs}ms` : '') +
      (typeof data.eval_count === 'number' ? ` eval_tokens=${data.eval_count}` : ''),
  );

  const content = data.message?.content?.trim();
  if (!content) {
    console.error(`[ollama] empty response content for model=${model}`);
    throw new Error('Ollama returned an empty response');
  }
  return { content, durationMs, model };
}

export async function callOllamaChat(
  messages: OllamaChatMessage[],
  formatSchema: Record<string, unknown> = RECIPE_JSON_SCHEMA,
  timeoutMs?: number,
): Promise<string> {
  const result = await callOllamaChatDetailed(messages, formatSchema, timeoutMs);
  return result.content;
}

function toExtractedDraft(
  parsed: z.infer<typeof ollamaResponseSchema>,
  remoteImageUrl: string | null,
): ExtractedRecipeDraft {
  const ingredients: Ingredient[] = parsed.ingredients.map((item, idx) => ({
    id: `ing-${idx + 1}`,
    quantity: item.quantity,
    unit: item.unit && item.unit.length > 0 ? item.unit : null,
    name: item.name,
    notes: item.notes && item.notes.length > 0 ? item.notes : null,
    aisle:
      item.aisle && (AISLE_CATEGORIES as readonly string[]).includes(item.aisle)
        ? item.aisle
        : guessAisle(item.name),
  }));

  const steps: RecipeStep[] = parsed.steps.map((text, idx) => ({
    id: `step-${idx + 1}`,
    order: idx + 1,
    text,
  }));

  return {
    title: parsed.title,
    servings: parsed.servings,
    prepMinutes: parsed.prepMinutes,
    cookMinutes: parsed.cookMinutes,
    ingredients,
    steps,
    tags: parsed.tags,
    notes: parsed.notes,
    remoteImageUrl,
  };
}

export async function extractRecipeWithOllama(
  cleanedSourceText: string,
  remoteImageUrl: string | null = null,
  onTiming?: (meta: { ollamaMs: number; model: string }) => void,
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
    const chatResult = await callOllamaChatDetailed(messages);
    totalOllamaMs += chatResult.durationMs;
    lastModel = chatResult.model;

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
