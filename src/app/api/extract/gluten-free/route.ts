import { NextResponse } from 'next/server';
import { requireAuth } from '@/server/auth';
import {
  glutenFreeRefineRequestSchema,
  refineGlutenFreeSteps,
} from '@/server/extract/glutenFreeRefine';
import { enqueueExtractionJob } from '@/server/extract/jobRunner';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 120;

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const { searchParams } = new URL(request.url);
    const modeParam = searchParams.get('mode');

    const body: unknown = await request.json();
    const parsed = glutenFreeRefineRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ||
            'Invalid gluten-free refinement request',
        },
        { status: 400 },
      );
    }

    const {
      recipeId,
      async: asyncFlag,
      title,
      prepMinutes,
      cookMinutes,
      ingredients,
      steps,
      changes,
    } = parsed.data;

    if (modeParam === 'queue' || asyncFlag === true) {
      const job = await enqueueExtractionJob({
        householdId: auth.user.householdId,
        userId: auth.user.id,
        sourceType: 'gluten_free',
        sourceLabel: `Gluten-Free: ${title}`.slice(0, 500),
        payload: {
          glutenFree: {
            recipeId: recipeId ?? null,
            title,
            prepMinutes: prepMinutes ?? null,
            cookMinutes: cookMinutes ?? null,
            ingredients,
            steps,
            changes,
          },
        },
      });
      return NextResponse.json({ job }, { status: 202 });
    }

    const result = await refineGlutenFreeSteps({
      title,
      prepMinutes: prepMinutes ?? null,
      cookMinutes: cookMinutes ?? null,
      ingredients,
      steps,
      changes,
    });

    return NextResponse.json({
      addedIngredients: result.addedIngredients,
      ingredientAdjustments: result.ingredientAdjustments,
      stepNotes: result.stepNotes,
      ...(result.prepMinutes !== undefined
        ? { prepMinutes: result.prepMinutes }
        : {}),
      ...(result.cookMinutes !== undefined
        ? { cookMinutes: result.cookMinutes }
        : {}),
      adjustments: result.adjustments,
      ...(result.notes ? { notes: result.notes } : {}),
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to refine gluten-free steps';
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
