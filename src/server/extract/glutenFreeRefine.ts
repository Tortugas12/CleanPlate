import { z } from 'zod';
import { guessAisle, splitParentheticalNotes } from '@/domain/jsonld';
import { AISLE_CATEGORIES } from '@/domain/types';
import {
  callOllamaChatDetailed,
  type OllamaProgressInfo,
} from '@/server/extract/ollama';

export const GF_REFINE_TIMEOUT_MS = 120_000;

const glutenFreeIngredientInputSchema = z.object({
  id: z.string().min(1).optional(),
  quantity: z.number().finite().positive().nullable().optional(),
  unit: z.string().trim().max(40).nullable().optional(),
  name: z.string().trim().min(1).max(200),
  notes: z.string().trim().max(200).nullable().optional(),
  aisle: z.string().trim().max(64).optional(),
});

export const glutenFreeRefineRequestSchema = z.object({
  recipeId: z.string().uuid().nullable().optional(),
  async: z.boolean().optional(),
  title: z.string().trim().min(1).max(255),
  prepMinutes: z.number().int().min(0).max(10000).nullable().optional(),
  cookMinutes: z.number().int().min(0).max(10000).nullable().optional(),
  ingredients: z.array(glutenFreeIngredientInputSchema).min(1).max(100),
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

export interface GlutenFreeRefinedIngredient {
  id?: string;
  quantity: number | null;
  unit: string | null;
  name: string;
  notes: string | null;
  aisle?: string;
}

export interface GlutenFreeRefineResult {
  steps: string[];
  ingredients?: GlutenFreeRefinedIngredient[];
  prepMinutes?: number | null;
  cookMinutes?: number | null;
  adjustments: string[];
  notes: string | null;
  model: string;
}

const GF_REFINE_JSON_SCHEMA = {
  type: 'object',
  required: ['steps', 'adjustments'],
  properties: {
    steps: {
      type: 'array',
      items: { type: 'string' },
    },
    ingredients: {
      type: 'array',
      items: {
        type: 'object',
        required: ['quantity', 'unit', 'name', 'notes'],
        properties: {
          id: { type: 'string' },
          quantity: { type: ['number', 'null'] },
          unit: { type: ['string', 'null'] },
          name: { type: 'string' },
          notes: { type: ['string', 'null'] },
          aisle: { type: 'string' },
        },
      },
    },
    prepMinutes: { type: ['integer', 'null'] },
    cookMinutes: { type: ['integer', 'null'] },
    adjustments: {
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
  ingredients: z
    .array(
      z.object({
        id: z.string().trim().min(1).optional(),
        quantity: z.number().finite().positive().nullable().catch(null),
        unit: z.string().trim().max(40).nullable().catch(null),
        name: z.string().trim().min(1).max(200),
        notes: z.string().trim().max(200).nullable().catch(null),
        aisle: z.string().trim().max(64).optional(),
      }),
    )
    .optional(),
  prepMinutes: z.number().int().min(0).max(10000).nullable().optional(),
  cookMinutes: z.number().int().min(0).max(10000).nullable().optional(),
  adjustments: z.array(z.string().trim().min(1).max(300)).max(20).catch([]),
  notes: z.string().trim().max(1000).nullable().optional(),
});

const GF_REFINE_SYSTEM_PROMPT = `You are a culinary recipe editor specializing in gluten-free cooking and baking.
You will receive a recipe whose ingredients have already been converted to gluten-free equivalents, along with the substitutions made, current prep/cook times, ingredients, and cooking steps.
Your job:
1. Evaluate ingredient ratios, moisture, and binders: if gluten-free baking/cooking requires a small quantity adjustment (e.g., extra liquid/milk/egg, slightly less/more flour, adding 1/4-1/2 tsp xanthan gum if not already in a 1:1 blend), return the full updated "ingredients" array preserving each ingredient's "id" when unchanged. Omit "ingredients" if no quantity/ratio changes are needed. Put parenthetical remarks into "notes", not "name".
2. Evaluate prep/cook timing and oven temperatures: if a gluten-free hydration rest (e.g. +10-15 mins prep), slightly lower oven temperature with longer bake time, or shorter GF pasta boil time is needed, update "prepMinutes" and/or "cookMinutes" and reflect the exact timing/temperature cues inside "steps".
3. Rewrite "steps" cleanly in the same chronological sequence so they match the gluten-free substitutions smoothly and include practical GF cues (batter rest, oven temp/bake time tweaks, pasta doneness checks, cross-contact prevention).
4. Return "adjustments": a concise bullet-ready array of strings summarizing every ratio, binder, hydration rest, cook-time, or temperature adjustment you applied (or [] if only minor wording edits were made).
5. Optionally include a short "notes" string (1-2 sentences max) with a helpful gluten-free culinary tip, or null.
Return ONLY valid JSON matching the schema.`;

export async function refineGlutenFreeSteps(
  input: Pick<
    GlutenFreeRefineInput,
    'title' | 'prepMinutes' | 'cookMinutes' | 'ingredients' | 'steps' | 'changes'
  >,
  options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
    onProgress?: (info: OllamaProgressInfo) => void;
    onValidating?: () => void;
  },
): Promise<GlutenFreeRefineResult> {
  const ingredientSummary = input.ingredients
    .map((i, idx) =>
      [
        i.id ? `[${i.id}]` : `[ing-${idx + 1}]`,
        i.quantity ?? '',
        i.unit ?? '',
        i.name,
        i.notes ? `(${i.notes})` : '',
      ]
        .filter(Boolean)
        .join(' '),
    )
    .join('\n');

  const changesSummary =
    input.changes.length > 0
      ? input.changes
          .map((c) => `- "${c.original}" -> "${c.replacement}"`)
          .join('\n')
      : 'None (checking ratios, timings, and steps for gluten-free best practices)';

  const timingLines: string[] = [];
  if (typeof input.prepMinutes === 'number') {
    timingLines.push(`Prep Time: ${input.prepMinutes} minutes`);
  }
  if (typeof input.cookMinutes === 'number') {
    timingLines.push(`Cook Time: ${input.cookMinutes} minutes`);
  }

  const userPrompt = [
    `Recipe Title: ${input.title}`,
    ...(timingLines.length > 0 ? timingLines : []),
    '',
    'Gluten-Free Substitutions Applied:',
    changesSummary,
    '',
    'Current Ingredients:',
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

  options?.onValidating?.();

  const json: unknown = JSON.parse(chatResult.content);
  const validated = refineResponseSchema.safeParse(json);
  if (!validated.success) {
    throw new Error('Local AI returned an invalid gluten-free refinement structure.');
  }

  let normalizedIngredients: GlutenFreeRefinedIngredient[] | undefined;
  if (
    Array.isArray(validated.data.ingredients) &&
    validated.data.ingredients.length > 0
  ) {
    normalizedIngredients = validated.data.ingredients.map((item, idx) => {
      const original = input.ingredients[idx];
      const cleaned = splitParentheticalNotes(
        item.name,
        item.notes && item.notes.length > 0 ? item.notes : null,
      );
      const name = cleaned.name || item.name;
      const aisle =
        item.aisle && (AISLE_CATEGORIES as readonly string[]).includes(item.aisle)
          ? item.aisle
          : original?.aisle &&
              (AISLE_CATEGORIES as readonly string[]).includes(original.aisle)
            ? original.aisle
            : guessAisle(name);

      return {
        id: item.id || original?.id || `ing-${idx + 1}`,
        quantity: item.quantity,
        unit: item.unit && item.unit.length > 0 ? item.unit : null,
        name,
        notes: cleaned.notes,
        aisle,
      };
    });
  }

  return {
    steps: validated.data.steps,
    ...(normalizedIngredients ? { ingredients: normalizedIngredients } : {}),
    ...(validated.data.prepMinutes !== undefined
      ? { prepMinutes: validated.data.prepMinutes }
      : {}),
    ...(validated.data.cookMinutes !== undefined
      ? { cookMinutes: validated.data.cookMinutes }
      : {}),
    adjustments: validated.data.adjustments,
    notes: validated.data.notes?.trim() || null,
    model: chatResult.model,
  };
}
