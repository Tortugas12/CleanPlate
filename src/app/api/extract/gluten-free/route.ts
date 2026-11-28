import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth } from '@/server/auth';
import { callOllamaChat } from '@/server/extract/ollama';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const GF_REFINE_TIMEOUT_MS = 90_000;

const refineRequestSchema = z.object({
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

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const body: unknown = await request.json();
    const parsed = refineRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid gluten-free refinement request' },
        { status: 400 },
      );
    }

    const { title, ingredients, steps, changes } = parsed.data;
    const ingredientSummary = ingredients
      .map((i) =>
        [i.quantity ?? '', i.unit ?? '', i.name, i.notes ? `(${i.notes})` : '']
          .filter(Boolean)
          .join(' '),
      )
      .join('\n');

    const changesSummary =
      changes.length > 0
        ? changes.map((c) => `- "${c.original}" -> "${c.replacement}"`).join('\n')
        : 'None (checking steps for general gluten-free clarity)';

    const userPrompt = [
      `Recipe Title: ${title}`,
      '',
      'Gluten-Free Substitutions Applied:',
      changesSummary,
      '',
      'Updated Ingredients:',
      ingredientSummary,
      '',
      'Current Steps:',
      ...steps.map((s, idx) => `${idx + 1}. ${s}`),
    ].join('\n');

    const raw = await callOllamaChat(
      [
        { role: 'system', content: GF_REFINE_SYSTEM_PROMPT },
        { role: 'user', content: userPrompt },
      ],
      GF_REFINE_JSON_SCHEMA,
      GF_REFINE_TIMEOUT_MS,
    );

    const json: unknown = JSON.parse(raw);
    const validated = refineResponseSchema.safeParse(json);
    if (!validated.success) {
      return NextResponse.json(
        { error: 'Local AI returned an invalid gluten-free step structure.' },
        { status: 502 },
      );
    }

    return NextResponse.json({
      steps: validated.data.steps,
      ...(validated.data.notes ? { notes: validated.data.notes } : {}),
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to refine gluten-free steps';
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
