import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { desc, eq } from 'drizzle-orm';
import { db, parseJsonColumn } from '@/db';
import { recipes } from '@/db/schema';
import {
  recipeInputSchema,
  type Ingredient,
  type RecipeRecord,
  type RecipeStep,
} from '@/domain/types';
import { requireAuth } from '@/server/auth';
import { broadcastHouseholdEvent } from '@/server/events';
import { cacheRemoteImage } from '@/server/images';

export const dynamic = 'force-dynamic';

export function serializeRecipeRow(
  row: typeof recipes.$inferSelect,
): RecipeRecord {
  return {
    id: row.id,
    householdId: row.householdId,
    createdBy: row.createdBy,
    title: row.title,
    sourceUrl: row.sourceUrl,
    sourceType: row.sourceType,
    imagePath: row.imagePath,
    servings: Number(row.servings) || 4,
    prepMinutes: row.prepMinutes,
    cookMinutes: row.cookMinutes,
    ingredients: parseJsonColumn<Ingredient[]>(row.ingredients, []),
    steps: parseJsonColumn<RecipeStep[]>(row.steps, []),
    tags: parseJsonColumn<string[]>(row.tags, []),
    isFavorite: Boolean(row.isFavorite),
    notes: row.notes,
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : String(row.createdAt),
    updatedAt:
      row.updatedAt instanceof Date
        ? row.updatedAt.toISOString()
        : String(row.updatedAt),
  };
}

export async function GET() {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const rows = await db
    .select()
    .from(recipes)
    .where(eq(recipes.householdId, auth.user.householdId))
    .orderBy(desc(recipes.updatedAt));

  return NextResponse.json({
    recipes: rows.map(serializeRecipeRow),
  });
}

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const body: unknown = await request.json();
    const parsed = recipeInputSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid recipe data' },
        { status: 400 },
      );
    }

    const data = parsed.data;
    let imagePath = data.imagePath || null;
    if (!imagePath && data.remoteImageUrl) {
      imagePath = await cacheRemoteImage(data.remoteImageUrl);
    }

    const id = crypto.randomUUID();
    await db.insert(recipes).values({
      id,
      householdId: auth.user.householdId,
      createdBy: auth.user.id,
      title: data.title,
      sourceUrl: data.sourceUrl || null,
      sourceType: data.sourceType,
      imagePath,
      servings: data.servings.toFixed(2),
      prepMinutes: data.prepMinutes ?? null,
      cookMinutes: data.cookMinutes ?? null,
      ingredients: data.ingredients,
      steps: data.steps,
      tags: data.tags,
      isFavorite: data.isFavorite,
      notes: data.notes ?? null,
    });

    const created = await db
      .select()
      .from(recipes)
      .where(eq(recipes.id, id))
      .limit(1);

    broadcastHouseholdEvent(auth.user.householdId, 'recipes');

    return NextResponse.json(
      { recipe: created[0] ? serializeRecipeRow(created[0]) : null },
      { status: 201 },
    );
  } catch (err) {
    console.error('[api/recipes POST] error:', err);
    return NextResponse.json(
      { error: 'Failed to create recipe' },
      { status: 500 },
    );
  }
}
