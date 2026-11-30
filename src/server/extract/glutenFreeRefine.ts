import { z } from 'zod';
import {
  callOllamaChatDetailed,
  type OllamaProgressInfo,
} from '@/server/extract/ollama';

export const GF_REFINE_TIMEOUT_MS = 120_000;

export const glutenFreeRefineRequestSchema = z.object({
  recipeId: z.string().uuid().nullable().optional(),
  async: z.boolean().optional(),
  title: z.string().trim().min(1).max(255),
  ingredients: z
    .array(
      z.object({
        quantity: z.number().finite().positive().nullable().optional(),
        unit: z.string().trim().max(40).nullable().optional(),
        name: z.string().trim().min(1).max(200),
        notes: z.string().trim().max(200).nullable().optional(),
      }),
    )
    .min(1)
    .max(100),
  steps: z.array(z.string().trim().min(1).max(4000)).min(1).max(100),
  changes: z
    .array(
      z.object({
        original: z.string().trim().min(1).max(200),
        replacement: z.string().trim().min(1).max(200),
      }),
    )
    .max(50),
});

export type GlutenFreeRefineInput = z.infer<typeof glutenFreeRefineRequestSchema>;

export interface GlutenFreeRefineResult {
  steps: string[];
  notes: string | null;
  model: string;
}

const GF_REFINE_JSON_SCHEMA = {
  type: 'object',
  required: ['steps'],
  properties: {
    steps: {
      type: 'array',
      items: { type: 'string' },
    },
    notes: {
      type: ['string', 'null'],
    },
  },
};

const refineResponseSchema = z.object({
  steps: z.array(z.string().trim().min(1).max(4000)).min(1),
  notes: z.string().trim().max(1000).nullable().optional(),
});

const GF_REFINE_SYSTEM_PROMPT = `You are a culinary recipe editor specializing in gluten-free cooking and baking.
You will receive a recipe whose ingredients have already been converted to gluten-free equivalents, along with the list of substitutions made and the current step instructions.
Your job:
1. Refine the wording of each cooking step so it matches the gluten-free substitutions smoothly and adds concise practical gluten-free adjustments where helpful (for example: resting GF batter 10-15 minutes for hydration, checking GF pasta early so it does not overcook, avoiding cross-contact, or adjusting bake/thickening cues).
2. Keep the same step sequence and keep steps clear, concise, and practical.
3. Optionally include a short "notes" string (1-2 sentences max) with a helpful gluten-free baking/cooking tip, or null if unnecessary.
Return ONLY valid JSON matching the schema: { "steps": string[], "notes": string | null }.`;

export async function refineGlutenFreeSteps(
  input: Pick<GlutenFreeRefineInput, 'title' | 'ingredients' | 'steps' | 'changes'>,
  options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
    onProgress?: (info: OllamaProgressInfo) => void;
  },
): Promise<GlutenFreeRefineResult> {
  const ingredientSummary = input.ingredients
    .map((i) =>
      [i.quantity ?? '', i.unit ?? '', i.name, i.notes ? `(${i.notes})` : '']
        .filter(Boolean)
        .join(' '),
    )
    .join('\n');

  const changesSummary =
    input.changes.length > 0
      ? input.changes.map((c) => `- "${c.original}" -> "${c.replacement}"`).join('\n')
      : 'None (checking steps for general gluten-free clarity)';

  const userPrompt = [
    `Recipe Title: ${input.title}`,
    '',
    'Gluten-Free Substitutions Applied:',
    changesSummary,
    '',
    'Updated Ingredients:',
    ingredientSummary,
    '',
    'Current Steps:',
    ...input.steps.map((s, idx) => `${idx + 1}. ${s}`),
  ].join('\n');

  const chatResult = await callOllamaChatDetailed(
    [
      { role: 'system', content: GF_REFINE_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ],
    GF_REFINE_JSON_SCHEMA,
    {
      timeoutMs: options?.timeoutMs ?? GF_REFINE_TIMEOUT_MS,
      signal: options?.signal,
      onProgress: options?.onProgress,
    },
  );

  const json: unknown = JSON.parse(chatResult.content);
  const validated = refineResponseSchema.safeParse(json);
  if (!validated.success) {
    throw new Error('Local AI returned an invalid gluten-free step structure.');
  }

  return {
    steps: validated.data.steps,
    notes: validated.data.notes?.trim() || null,
    model: chatResult.model,
  };
}
