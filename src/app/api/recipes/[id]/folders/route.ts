import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { recipes } from '@/db/schema';
import { requireAuth } from '@/server/auth';
import { broadcastHouseholdEvent } from '@/server/events';
import { setRecipeFolders } from '@/server/folders';

export const dynamic = 'force-dynamic';

const putFoldersSchema = z.object({
  folderIds: z.array(z.string().uuid()).max(50),
});

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const { id } = await context.params;
  const existing = await db
    .select({ id: recipes.id })
    .from(recipes)
    .where(and(eq(recipes.id, id), eq(recipes.householdId, auth.user.householdId)))
    .limit(1);

  if (!existing[0]) {
    return NextResponse.json({ error: 'Recipe not found' }, { status: 404 });
  }

  try {
    const body: unknown = await request.json();
    const parsed = putFoldersSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid folder selection' },
        { status: 400 },
      );
    }

    const folderIds = await setRecipeFolders(
      id,
      auth.user.householdId,
      parsed.data.folderIds,
    );

    broadcastHouseholdEvent(auth.user.householdId, 'recipes');
    broadcastHouseholdEvent(auth.user.householdId, 'folders');

    return NextResponse.json({ folderIds });
  } catch (err) {
    console.error('[api/recipes/[id]/folders PUT] error:', err);
    return NextResponse.json(
      { error: 'Failed to update recipe folders' },
      { status: 500 },
    );
  }
}
