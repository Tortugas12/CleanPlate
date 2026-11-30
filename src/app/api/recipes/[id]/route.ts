import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { recipes } from '@/db/schema';
import { recipeInputSchema } from '@/domain/types';
import { requireAuth } from '@/server/auth';
import { broadcastHouseholdEvent } from '@/server/events';
import { getFolderIdsByRecipeIds, setRecipeFolders } from '@/server/folders';
import { cacheRemoteImage, deleteLocalImageIfUnused } from '@/server/images';
import { serializeRecipeRow } from '../route';

export const dynamic = 'force-dynamic';

const partialRecipeSchema = recipeInputSchema.partial();

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const { id } = await context.params;
  const rows = await db
    .select()
    .from(recipes)
    .where(and(eq(recipes.id, id), eq(recipes.householdId, auth.user.householdId)))
    .limit(1);

  const row = rows[0];
  if (!row) {
    return NextResponse.json({ error: 'Recipe not found' }, { status: 404 });
  }

  const folderMap = await getFolderIdsByRecipeIds([row.id]);
  return NextResponse.json({
    recipe: serializeRecipeRow(row, folderMap.get(row.id) ?? []),
  });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const { id } = await context.params;
  const existing = await db
    .select()
    .from(recipes)
    .where(and(eq(recipes.id, id), eq(recipes.householdId, auth.user.householdId)))
    .limit(1);

  const previousRecipe = existing[0];
  if (!previousRecipe) {
    return NextResponse.json({ error: 'Recipe not found' }, { status: 404 });
  }

  try {
    const body: unknown = await request.json();
    const parsed = partialRecipeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid recipe update' },
        { status: 400 },
      );
    }

    const d = parsed.data;
    const updates: Partial<typeof recipes.$inferInsert> = {};

    if (d.title !== undefined) updates.title = d.title;
    if (d.sourceUrl !== undefined) updates.sourceUrl = d.sourceUrl || null;
    if (d.sourceType !== undefined) updates.sourceType = d.sourceType;
    if (d.servings !== undefined) updates.servings = d.servings.toFixed(2);
    if (d.prepMinutes !== undefined) updates.prepMinutes = d.prepMinutes;
    if (d.cookMinutes !== undefined) updates.cookMinutes = d.cookMinutes;
    if (d.ingredients !== undefined) updates.ingredients = d.ingredients;
    if (d.steps !== undefined) updates.steps = d.steps;
    if (d.tags !== undefined) updates.tags = d.tags;
    if (d.isFavorite !== undefined) updates.isFavorite = d.isFavorite;
    if (d.notes !== undefined) updates.notes = d.notes;

    if (d.imagePath !== undefined) {
      updates.imagePath = d.imagePath;
    } else if (d.remoteImageUrl) {
      const cached = await cacheRemoteImage(d.remoteImageUrl);
      if (cached) updates.imagePath = cached;
    }

    if (Object.keys(updates).length > 0) {
      await db
        .update(recipes)
        .set(updates)
        .where(
          and(eq(recipes.id, id), eq(recipes.householdId, auth.user.householdId)),
        );
    }

    if (d.folderIds !== undefined) {
      await setRecipeFolders(id, auth.user.householdId, d.folderIds);
      broadcastHouseholdEvent(auth.user.householdId, 'folders');
    }

    if (
      previousRecipe.imagePath &&
      updates.imagePath !== undefined &&
      updates.imagePath !== previousRecipe.imagePath
    ) {
      await deleteLocalImageIfUnused(previousRecipe.imagePath);
    }

    const [updated, folderMap] = await Promise.all([
      db
        .select()
        .from(recipes)
        .where(
          and(eq(recipes.id, id), eq(recipes.householdId, auth.user.householdId)),
        )
        .limit(1),
      getFolderIdsByRecipeIds([id]),
    ]);

    broadcastHouseholdEvent(auth.user.householdId, 'recipes');

    return NextResponse.json({
      recipe: updated[0]
        ? serializeRecipeRow(updated[0], folderMap.get(id) ?? [])
        : null,
    });
  } catch (err) {
    console.error('[api/recipes/[id] PATCH] error:', err);
    return NextResponse.json(
      { error: 'Failed to update recipe' },
      { status: 500 },
    );
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const { id } = await context.params;
  const existing = await db
    .select({ imagePath: recipes.imagePath })
    .from(recipes)
    .where(and(eq(recipes.id, id), eq(recipes.householdId, auth.user.householdId)))
    .limit(1);

  await db
    .delete(recipes)
    .where(and(eq(recipes.id, id), eq(recipes.householdId, auth.user.householdId)));

  if (existing[0]?.imagePath) {
    await deleteLocalImageIfUnused(existing[0].imagePath);
  }

  broadcastHouseholdEvent(auth.user.householdId, 'recipes');

  return NextResponse.json({ ok: true });
}
