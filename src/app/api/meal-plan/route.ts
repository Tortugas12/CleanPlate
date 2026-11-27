import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { and, asc, eq, gte, lte } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { mealPlanEntries, recipes } from '@/db/schema';
import { MEAL_TYPES, type MealPlanEntryRecord } from '@/domain/types';
import { requireAuth } from '@/server/auth';
import { broadcastHouseholdEvent } from '@/server/events';

export const dynamic = 'force-dynamic';

const createEntrySchema = z.object({
  planDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format'),
  mealType: z.enum(MEAL_TYPES),
  recipeId: z.string().min(1),
  servingsOverride: z.number().finite().positive().max(200).nullable().optional(),
});

export async function GET(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const { searchParams } = new URL(request.url);
  const start = searchParams.get('start');
  const end = searchParams.get('end');

  const conditions = [eq(mealPlanEntries.householdId, auth.user.householdId)];
  if (start && /^\d{4}-\d{2}-\d{2}$/.test(start)) {
    conditions.push(gte(mealPlanEntries.planDate, start));
  }
  if (end && /^\d{4}-\d{2}-\d{2}$/.test(end)) {
    conditions.push(lte(mealPlanEntries.planDate, end));
  }

  const rows = await db
    .select({
      entry: mealPlanEntries,
      recipe: {
        id: recipes.id,
        title: recipes.title,
        imagePath: recipes.imagePath,
        servings: recipes.servings,
        prepMinutes: recipes.prepMinutes,
        cookMinutes: recipes.cookMinutes,
      },
    })
    .from(mealPlanEntries)
    .innerJoin(recipes, eq(mealPlanEntries.recipeId, recipes.id))
    .where(and(...conditions))
    .orderBy(asc(mealPlanEntries.planDate), asc(mealPlanEntries.createdAt));

  const entries: MealPlanEntryRecord[] = rows.map(({ entry, recipe }) => ({
    id: entry.id,
    householdId: entry.householdId,
    planDate: entry.planDate,
    mealType: entry.mealType,
    recipeId: entry.recipeId,
    servingsOverride: entry.servingsOverride
      ? Number(entry.servingsOverride)
      : null,
    createdAt:
      entry.createdAt instanceof Date
        ? entry.createdAt.toISOString()
        : String(entry.createdAt),
    recipe: {
      id: recipe.id,
      title: recipe.title,
      imagePath: recipe.imagePath,
      servings: Number(recipe.servings) || 4,
      prepMinutes: recipe.prepMinutes,
      cookMinutes: recipe.cookMinutes,
    },
  }));

  return NextResponse.json({ entries });
}

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const body: unknown = await request.json();
    const parsed = createEntrySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid meal plan entry' },
        { status: 400 },
      );
    }

    // Verify recipe belongs to this household
    const foundRecipe = await db
      .select({ id: recipes.id })
      .from(recipes)
      .where(
        and(
          eq(recipes.id, parsed.data.recipeId),
          eq(recipes.householdId, auth.user.householdId),
        ),
      )
      .limit(1);

    if (!foundRecipe[0]) {
      return NextResponse.json({ error: 'Recipe not found' }, { status: 404 });
    }

    const id = crypto.randomUUID();
    await db.insert(mealPlanEntries).values({
      id,
      householdId: auth.user.householdId,
      planDate: parsed.data.planDate,
      mealType: parsed.data.mealType,
      recipeId: parsed.data.recipeId,
      servingsOverride: parsed.data.servingsOverride
        ? parsed.data.servingsOverride.toFixed(2)
        : null,
    });

    broadcastHouseholdEvent(auth.user.householdId, 'meal-plan');
    return NextResponse.json({ id }, { status: 201 });
  } catch (err) {
    console.error('[api/meal-plan POST] error:', err);
    return NextResponse.json(
      { error: 'Failed to add meal plan entry' },
      { status: 500 },
    );
  }
}

export async function DELETE(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  if (!id) {
    return NextResponse.json({ error: 'Entry id is required' }, { status: 400 });
  }

  await db
    .delete(mealPlanEntries)
    .where(
      and(
        eq(mealPlanEntries.id, id),
        eq(mealPlanEntries.householdId, auth.user.householdId),
      ),
    );

  broadcastHouseholdEvent(auth.user.householdId, 'meal-plan');
  return NextResponse.json({ ok: true });
}
