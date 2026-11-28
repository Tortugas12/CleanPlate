import { z } from 'zod';
import {
  AISLE_CATEGORIES,
  type Ingredient,
  type RecipeStep,
} from '@/domain/types';
import { guessAisle, type ExtractedRecipeDraft } from '@/domain/jsonld';

export const OLLAMA_MAX_INPUT_CHARS = 6000;
const OLLAMA_TIMEOUT_MS = 300_000; // 5 minutes for cold model loads on low-power iGPU

const RECIPE_SYSTEM_PROMPT = `You are a culinary recipe extractor. Convert the user's messy recipe webpage text, video caption, or transcript into a clean, zero-fluff structured JSON object.
Rules:
- Remove all life stories, ads, sponsorships, and filler.
- "title": concise recipe title (string).
- "servings": positive number (default 4 if not stated).
- "prepMinutes": integer minutes or null.
- "cookMinutes": integer minutes or null.
- "ingredients": array of objects with:
  - "quantity": positive number or null (convert fractions like 1/2 to 0.5)
  - "unit": standard unit string ("tsp", "tbsp", "cup", "oz", "fl oz", "lb", "g", "kg", "ml", "L", "clove", "can", "pinch", etc.) or null
  - "name": clean ingredient name without prep adjectives if possible
  - "notes": prep instructions like "finely diced" or null
  - "aisle": one of "Produce", "Dairy & Eggs", "Meat & Seafood", "Bakery", "Pantry & Dry Goods", "Spices", "Frozen", "Other"
- "steps": ordered array of clear, concise cooking step strings.
- "tags": up to 5 short lowercase tags (e.g., "dinner", "quick", "pasta").
- "notes": optional short tip or null.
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

interface OllamaChatResponse {
  message?: { content?: string };
  total_duration?: number;
  load_duration?: number;
  eval_count?: number;
}

export async function callOllamaChat(
  messages: OllamaChatMessage[],
  formatSchema: Record<string, unknown> = RECIPE_JSON_SCHEMA,
  timeoutMs: number = OLLAMA_TIMEOUT_MS,
): Promise<string> {
  const baseUrl = (
    process.env.OLLAMA_BASE_URL || 'http://cleanplate-ollama:11434'
  ).replace(/\/+$/, '');
  const model = process.env.OLLAMA_MODEL || 'qwen2.5:3b';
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
        keep_alive: '15m',
        options: { temperature: 0, num_ctx: 4096 },
        messages,
        format: formatSchema,
      }),
      signal: AbortSignal.timeout(timeoutMs),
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
        `Local Ollama AI timed out after ${Math.round(timeoutMs / 1000)}s while running "${model}".`,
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
  const totalDurationMs =
    typeof data.total_duration === 'number'
      ? Math.round(data.total_duration / 1_000_000)
      : Date.now() - startedAt;
  const loadDurationMs =
    typeof data.load_duration === 'number'
      ? Math.round(data.load_duration / 1_000_000)
      : null;

  console.info(
    `[ollama] completed model=${model} total_duration=${totalDurationMs}ms` +
      (loadDurationMs !== null ? ` load_duration=${loadDurationMs}ms` : '') +
      (typeof data.eval_count === 'number' ? ` eval_tokens=${data.eval_count}` : ''),
  );

  const content = data.message?.content?.trim();
  if (!content) {
    console.error(`[ollama] empty response content for model=${model}`);
    throw new Error('Ollama returned an empty response');
  }
  return content;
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
): Promise<ExtractedRecipeDraft> {
  const trimmed = cleanedSourceText.trim().slice(0, OLLAMA_MAX_INPUT_CHARS);
  if (trimmed.length < 20) {
    throw new Error('Not enough recipe text found to extract');
  }

  const messages: OllamaChatMessage[] = [
    { role: 'system', content: RECIPE_SYSTEM_PROMPT },
    { role: 'user', content: trimmed },
  ];

  let lastError = 'Invalid JSON structure';

  // Initial attempt + at most 1 corrective retry with validation feedback
  for (let attempt = 0; attempt < 2; attempt++) {
    const rawContent = await callOllamaChat(messages);
    try {
      const json: unknown = JSON.parse(rawContent);
      const validated = ollamaResponseSchema.safeParse(json);
      if (validated.success) {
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
      { role: 'assistant', content: rawContent },
      {
        role: 'user',
        content: `Your JSON failed validation: ${lastError}. Return corrected JSON matching the schema with at least one ingredient and one step.`,
      },
    );
  }

  throw new Error(`Local AI could not structure this recipe (${lastError})`);
}
