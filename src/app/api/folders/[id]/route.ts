import { NextResponse } from 'next/server';
import { and, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { folders, recipeFolders } from '@/db/schema';
import { slugifyFolderName } from '@/domain/folders';
import type { FolderRecord } from '@/domain/types';
import { requireAuth } from '@/server/auth';
import { broadcastHouseholdEvent } from '@/server/events';

export const dynamic = 'force-dynamic';

const renameFolderSchema = z.object({
  name: z.string().trim().min(1, 'Folder name is required').max(80),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const { id } = await context.params;
  const existingRows = await db
    .select()
    .from(folders)
    .where(and(eq(folders.id, id), eq(folders.householdId, auth.user.householdId)))
    .limit(1);

  const existing = existingRows[0];
  if (!existing) {
    return NextResponse.json({ error: 'Folder not found' }, { status: 404 });
  }
  if (existing.isSystem) {
    return NextResponse.json(
      { error: 'System folders cannot be renamed' },
      { status: 400 },
    );
  }

  try {
    const body: unknown = await request.json();
    const parsed = renameFolderSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid folder name' },
        { status: 400 },
      );
    }

    const name = parsed.data.name;
    const slug = slugifyFolderName(name);
    if (!slug) {
      return NextResponse.json(
        { error: 'Folder name must include at least one letter or number' },
        { status: 400 },
      );
    }

    const collision = await db
      .select({ id: folders.id })
      .from(folders)
      .where(
        and(
          eq(folders.householdId, auth.user.householdId),
          eq(folders.slug, slug),
          ne(folders.id, id),
        ),
      )
      .limit(1);

    if (collision[0]) {
      return NextResponse.json(
        { error: 'A folder with that name already exists' },
        { status: 409 },
      );
    }

    await db
      .update(folders)
      .set({ name, slug })
      .where(and(eq(folders.id, id), eq(folders.householdId, auth.user.householdId)));

    const countRows = await db
      .select({ count: sql<number>`count(*)` })
      .from(recipeFolders)
      .where(eq(recipeFolders.folderId, id));
    const recipeCount = Number(countRows[0]?.count ?? 0);

    broadcastHouseholdEvent(auth.user.householdId, 'folders');

    const folder: FolderRecord = {
      id: existing.id,
      householdId: existing.householdId,
      name,
      slug,
      isSystem: false,
      sortOrder: existing.sortOrder,
      recipeCount,
      createdAt:
        existing.createdAt instanceof Date
          ? existing.createdAt.toISOString()
          : String(existing.createdAt),
    };

    return NextResponse.json({ folder });
  } catch (err) {
    console.error('[api/folders/[id] PATCH] error:', err);
    return NextResponse.json(
      { error: 'Failed to rename folder' },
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
  const existingRows = await db
    .select()
    .from(folders)
    .where(and(eq(folders.id, id), eq(folders.householdId, auth.user.householdId)))
    .limit(1);

  const existing = existingRows[0];
  if (!existing) {
    return NextResponse.json({ error: 'Folder not found' }, { status: 404 });
  }
  if (existing.isSystem) {
    return NextResponse.json(
      { error: 'System folders cannot be deleted' },
      { status: 400 },
    );
  }

  await db
    .delete(folders)
    .where(and(eq(folders.id, id), eq(folders.householdId, auth.user.householdId)));

  broadcastHouseholdEvent(auth.user.householdId, 'folders');
  broadcastHouseholdEvent(auth.user.householdId, 'recipes');

  return NextResponse.json({ ok: true });
}
