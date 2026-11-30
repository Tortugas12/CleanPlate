import { z } from 'zod';
import {
  guessAisle,
  parseIngredientLine,
  splitParentheticalNotes,
} from '@/domain/jsonld';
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
  gfReplacement: z.string().trim().max(200).nullable().optional(),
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

export interface GlutenFreeAddedIngredient {
  id: string;
  quantity: number | null;
  unit: string | null;
  name: string;
  notes: string | null;
  aisle: string;
  isGfAddition: true;
}

export interface GlutenFreeIngredientAdjustment {
  id?: string;
  matchName: string;
  gfReplacement?: string | null;
  gfQuantity?: number | null;
  gfUnit?: string | null;
  gfNotes?: string | null;
}

export interface GlutenFreeStepNote {
  stepNumber: number;
  note: string;
}

export interface GlutenFreeRefineResult {
  addedIngredients: GlutenFreeAddedIngredient[];
  ingredientAdjustments: GlutenFreeIngredientAdjustment[];
  stepNotes: GlutenFreeStepNote[];
  prepMinutes?: number | null;
  cookMinutes?: number | null;
  adjustments: string[];
  notes: string | null;
  model: string;
}

const GF_REFINE_JSON_SCHEMA = {
  type: 'object',
  required: [
    'addedIngredients',
    'ingredientAdjustments',
    'stepNotes',
    'adjustments',
  ],
  properties: {
    addedIngredients: {
      type: 'array',
      items: {
        type: 'object',
        required: ['quantity', 'unit', 'name', 'notes'],
        properties: {
          quantity: { type: ['number', 'null'] },
          unit: { type: ['string', 'null'] },
          name: { type: 'string' },
          notes: { type: ['string', 'null'] },
          aisle: { type: 'string' },
        },
      },
    },
    ingredientAdjustments: {
      type: 'array',
      items: {
        type: 'object',
        required: ['matchName'],
        properties: {
          id: { type: 'string' },
          matchName: { type: 'string' },
          gfReplacement: { type: ['string', 'null'] },
          gfQuantity: { type: ['number', 'null'] },
          gfUnit: { type: ['string', 'null'] },
          gfNotes: { type: ['string', 'null'] },
        },
      },
    },
    stepNotes: {
      type: 'array',
      items: {
        type: 'object',
        required: ['stepNumber', 'note'],
        properties: {
          stepNumber: { type: 'integer' },
          note: { type: 'string' },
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
  addedIngredients: z
    .array(
      z.object({
        quantity: z.number().finite().positive().nullable().catch(null),
        unit: z.string().trim().max(40).nullable().catch(null),
        name: z.string().trim().min(1).max(200),
        notes: z.string().trim().max(200).nullable().catch(null),
        aisle: z.string().trim().max(64).optional(),
      }),
    )
    .max(20)
    .catch([]),
  ingredientAdjustments: z
    .array(
      z.object({
        id: z.string().trim().min(1).optional(),
        matchName: z.string().trim().min(1).max(200),
        gfReplacement: z.string().trim().max(200).nullable().optional(),
        gfQuantity: z.number().finite().positive().nullable().catch(null).optional(),
        gfUnit: z.string().trim().max(40).nullable().optional(),
        gfNotes: z.string().trim().max(200).nullable().optional(),
      }),
    )
    .max(50)
    .catch([]),
  stepNotes: z
    .array(
      z.object({
        stepNumber: z.number().int().min(1),
        note: z.string().trim().min(1).max(1000),
      }),
    )
    .max(100)
    .catch([]),
  prepMinutes: z.number().int().min(0).max(10000).nullable().optional(),
  cookMinutes: z.number().int().min(0).max(10000).nullable().optional(),
  adjustments: z.array(z.string().trim().min(1).max(300)).max(20).catch([]),
  notes: z.string().trim().max(1000).nullable().optional(),
});

const GF_REFINE_SYSTEM_PROMPT = `You are a culinary recipe editor specializing in non-destructive gluten-free cooking and baking adaptations.
You will receive a recipe with its original ingredients (and any GF substitutions already mapped), prep/cook times, and numbered original cooking steps.
Do NOT rewrite or delete the original recipe. Instead, return structured gluten-free overlays:
1. "addedIngredients": array of ANY new gluten-free ingredients needed (e.g., xanthan gum, extra egg, extra milk/liquid, cornstarch). Each entry must have { quantity, unit, name, notes, aisle }. Put parenthetical remarks into "notes", not "name". Return [] if no new ingredients are needed.
2. "ingredientAdjustments": array of ratio/quantity or swap refinements for EXISTING ingredients only (matched by "id" and "matchName"). Include only the fields that change for GF: "gfReplacement", "gfQuantity", "gfUnit", and/or "gfNotes" (e.g., "increased by 1/4 cup for GF hydration"). Return [] if no existing ingredient quantities/swaps need changing.
3. "stepNotes": array of { "stepNumber": 1-based integer, "note": string } for step-specific GF instructions (when to whisk in added ingredients like xanthan gum, batter hydration rest, oven temp/bake time tweaks, GF pasta doneness checks). Keep each note concise and actionable.
4. "adjustments": concise bullet-ready array of strings summarizing every addition, ratio, hydration rest, cook-time, or temperature adjustment applied.
5. Optionally update "prepMinutes" / "cookMinutes" and include a short "notes" string (1-2 sentences max) with a general GF culinary tip, or null.
Return ONLY valid JSON matching the schema.`;

const GF_ADDITION_MENTION_RE =
  /(?:add|include|whisk in|stir in|use)\s+([^.,;]*\b(xanthan gum|guar gum|psyllium husk|cornstarch|tapioca (?:starch|flour)|arrowroot|baking powder|apple cider vinegar)\b[^.,;]*)/gi;

const TRAILING_PURPOSE_RE =
  /\s+(?:to\s+(?:help|bind|improve|prevent|give|keep|ensure|add|replace|mimic)|for\s+(?:binding|structure|elasticity|gluten[- ]?free|gf|moisture|texture)|if\s+(?:your|the)\b).*$/i;

function pickDryMixingStepNumber(steps: string[]): number {
  const dryIndex = steps.findIndex((text) =>
    /\b(flour|dry ingredients|whisk|combine|sift|mix|bowl|batter|dough)\b/i.test(
      text,
    ),
  );
  return dryIndex >= 0 ? dryIndex + 1 : 1;
}

function formatMeasurePrefix(
  quantity: number | null,
  unit: string | null,
): string {
  const parts: string[] = [];
  if (quantity != null) parts.push(String(quantity));
  if (unit) parts.push(unit);
  return parts.length > 0 ? `${parts.join(' ')} ` : '';
}

/**
 * Deterministic safety net for small local Ollama models that mention a GF
 * addition (e.g., "Add 1/2 tsp xanthan gum") in prose `adjustments`/`stepNotes`/`notes`
 * while omitting it from `addedIngredients`.
 */
export function reconcileMissingGfAdditions(params: {
  existingIngredients: Array<{ name: string; gfReplacement?: string | null }>;
  steps: string[];
  addedIngredients: GlutenFreeAddedIngredient[];
  stepNotes: GlutenFreeStepNote[];
  adjustments: string[];
  notes: string | null;
}): {
  addedIngredients: GlutenFreeAddedIngredient[];
  stepNotes: GlutenFreeStepNote[];
} {
  const addedIngredients = params.addedIngredients.map((item) => ({ ...item }));
  const stepNotes = params.stepNotes.map((sn) => ({ ...sn }));

  const textPool: string[] = [
    ...params.adjustments,
    ...stepNotes.map((sn) => sn.note),
    ...(params.notes ? [params.notes] : []),
  ];

  const hasIngredientKeyword = (keyword: string): boolean => {
    const lowerKey = keyword.toLowerCase();
    const inExisting = params.existingIngredients.some(
      (ing) =>
        ing.name.toLowerCase().includes(lowerKey) ||
        Boolean(ing.gfReplacement?.toLowerCase().includes(lowerKey)),
    );
    if (inExisting) return true;
    return addedIngredients.some((ing) =>
      ing.name.toLowerCase().includes(lowerKey),
    );
  };

  let nextIdx = addedIngredients.length + 1;

  for (const text of textPool) {
    GF_ADDITION_MENTION_RE.lastIndex = 0;
    for (const match of text.matchAll(GF_ADDITION_MENTION_RE)) {
      const rawPhrase = (match[1] ?? '').trim();
      const canonicalKeyword = (match[2] ?? '').trim().toLowerCase();
      if (!rawPhrase || !canonicalKeyword) continue;
      if (hasIngredientKeyword(canonicalKeyword)) continue;

      const trimmedPhrase = rawPhrase
        .replace(TRAILING_PURPOSE_RE, '')
        .replace(/^(?:about|approx\.?|roughly|an?\s+extra)\s+/i, '')
        .trim();

      const parsed = parseIngredientLine(trimmedPhrase || canonicalKeyword);
      const cleaned = splitParentheticalNotes(parsed.name, parsed.notes);
      const cleanName = (cleaned.name || canonicalKeyword).trim();
      const aisle = guessAisle(cleanName);

      const newIngredient: GlutenFreeAddedIngredient = {
        id: `gf-add-${nextIdx}`,
        quantity: parsed.quantity,
        unit: parsed.unit,
        name: cleanName,
        notes: cleaned.notes || 'Added for gluten-free adaptation',
        aisle,
        isGfAddition: true,
      };
      nextIdx += 1;
      addedIngredients.push(newIngredient);

      const mentionedInStepNotes = stepNotes.some((sn) =>
        sn.note.toLowerCase().includes(canonicalKeyword),
      );
      if (!mentionedInStepNotes && params.steps.length > 0) {
        const targetStepNumber = pickDryMixingStepNumber(params.steps);
        const measure = formatMeasurePrefix(
          newIngredient.quantity,
          newIngredient.unit,
        );
        const additionSentence = `Whisk in ${measure}${newIngredient.name} for gluten-free structure.`;
        const existingStepNote = stepNotes.find(
          (sn) => sn.stepNumber === targetStepNumber,
        );
        if (existingStepNote) {
          existingStepNote.note = `${existingStepNote.note} ${additionSentence}`.slice(
            0,
            1000,
          );
        } else {
          stepNotes.push({
            stepNumber: targetStepNumber,
            note: additionSentence,
          });
        }
      }
    }
  }

  return { addedIngredients, stepNotes };
}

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
        i.gfReplacement ? `[GF swap: ${i.gfReplacement}]` : '',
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
      : 'None (checking ratios, binders, timings, and step notes for gluten-free best practices)';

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
    'Gluten-Free Substitutions Already Mapped:',
    changesSummary,
    '',
    'Recipe Ingredients:',
    ingredientSummary,
    '',
    'Original Steps:',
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
    throw new Error(
      'Local AI returned an invalid gluten-free refinement structure.',
    );
  }

  const normalizedAdded: GlutenFreeAddedIngredient[] =
    validated.data.addedIngredients.map((item, idx) => {
      const cleaned = splitParentheticalNotes(
        item.name,
        item.notes && item.notes.length > 0 ? item.notes : null,
      );
      const name = cleaned.name || item.name;
      const aisle =
        item.aisle && (AISLE_CATEGORIES as readonly string[]).includes(item.aisle)
          ? item.aisle
          : guessAisle(name);

      return {
        id: `gf-add-${idx + 1}`,
        quantity: item.quantity,
        unit: item.unit && item.unit.length > 0 ? item.unit : null,
        name,
        notes: cleaned.notes,
        aisle,
        isGfAddition: true,
      };
    });

  const normalizedAdjustments: GlutenFreeIngredientAdjustment[] =
    validated.data.ingredientAdjustments
      .map((adj) => {
        const cleanedReplacement = adj.gfReplacement
          ? splitParentheticalNotes(
              adj.gfReplacement,
              adj.gfNotes && adj.gfNotes.length > 0 ? adj.gfNotes : null,
            )
          : null;
        return {
          ...(adj.id ? { id: adj.id } : {}),
          matchName: adj.matchName,
          ...(cleanedReplacement
            ? { gfReplacement: cleanedReplacement.name }
            : adj.gfReplacement !== undefined
              ? { gfReplacement: adj.gfReplacement }
              : {}),
          ...(adj.gfQuantity !== undefined ? { gfQuantity: adj.gfQuantity } : {}),
          ...(adj.gfUnit !== undefined
            ? { gfUnit: adj.gfUnit && adj.gfUnit.length > 0 ? adj.gfUnit : null }
            : {}),
          ...(cleanedReplacement
            ? { gfNotes: cleanedReplacement.notes }
            : adj.gfNotes !== undefined
              ? { gfNotes: adj.gfNotes?.trim() || null }
              : {}),
        };
      })
      .filter(
        (adj) =>
          Boolean(adj.gfReplacement) ||
          adj.gfQuantity != null ||
          Boolean(adj.gfUnit) ||
          Boolean(adj.gfNotes),
      );

  // Merge duplicate stepNotes for the same valid 1-based stepNumber
  const stepNoteMap = new Map<number, string>();
  for (const sn of validated.data.stepNotes) {
    if (sn.stepNumber < 1 || sn.stepNumber > input.steps.length) continue;
    const prev = stepNoteMap.get(sn.stepNumber);
    stepNoteMap.set(
      sn.stepNumber,
      prev ? `${prev} ${sn.note}`.slice(0, 1000) : sn.note,
    );
  }
  const normalizedStepNotes: GlutenFreeStepNote[] = Array.from(
    stepNoteMap.entries(),
  )
    .sort((a, b) => a[0] - b[0])
    .map(([stepNumber, note]) => ({ stepNumber, note }));

  const generalNotes = validated.data.notes?.trim() || null;

  const reconciled = reconcileMissingGfAdditions({
    existingIngredients: input.ingredients,
    steps: input.steps,
    addedIngredients: normalizedAdded,
    stepNotes: normalizedStepNotes,
    adjustments: validated.data.adjustments,
    notes: generalNotes,
  });

  return {
    addedIngredients: reconciled.addedIngredients,
    ingredientAdjustments: normalizedAdjustments,
    stepNotes: reconciled.stepNotes,
    ...(validated.data.prepMinutes !== undefined
      ? { prepMinutes: validated.data.prepMinutes }
      : {}),
    ...(validated.data.cookMinutes !== undefined
      ? { cookMinutes: validated.data.cookMinutes }
      : {}),
    adjustments: validated.data.adjustments,
    notes: generalNotes,
    model: chatResult.model,
  };
}
