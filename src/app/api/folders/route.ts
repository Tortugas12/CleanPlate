import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { folders, recipeFolders, recipes } from '@/db/schema';
import { NEW_FOLDER_DAYS, slugifyFolderName } from '@/domain/folders';
import type { FolderRecord } from '@/domain/types';
import { requireAuth } from '@/server/auth';
import { broadcastHouseholdEvent } from '@/server/events';
import { ensureHouseholdSystemFolders } from '@/server/folders';

export const dynamic = 'force-dynamic';

const createFolderSchema = z.object({
  name: z.string().trim().min(1, 'Folder name is required').max(80),
});

function serializeFolder(
  row: typeof folders.$inferSelect,
  recipeCount: number,
): FolderRecord {
  return {
    id: row.id,
    householdId: row.householdId,
    name: row.name,
    slug: row.slug,
    isSystem: Boolean(row.isSystem),
    sortOrder: row.sortOrder,
    recipeCount,
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : String(row.createdAt),
  };
}

export async function GET() {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const folderRows = await ensureHouseholdSystemFolders(auth.user.householdId);
  const folderIds = folderRows.map((f) => f.id);

  const countMap = new Map<string, number>();
  if (folderIds.length > 0) {
    const countRows = await db
      .select({
        folderId: recipeFolders.folderId,
        count: sql<number>`count(*)`,
      })
      .from(recipeFolders)
      .where(inArray(recipeFolders.folderId, folderIds))
      .groupBy(recipeFolders.folderId);

    for (const row of countRows) {
      countMap.set(row.folderId, Number(row.count ?? 0));
    }
  }

  const cutoff = new Date(Date.now() - NEW_FOLDER_DAYS * 24 * 60 * 60 * 1000);
  const newCountRows = await db
    .select({ count: sql<number>`count(*)` })
    .from(recipes)
    .where(
      and(
        eq(recipes.householdId, auth.user.householdId),
        gte(recipes.createdAt, cutoff),
      ),
    );
  const newCount = Number(newCountRows[0]?.count ?? 0);

  return NextResponse.json({
    folders: folderRows.map((row) =>
      serializeFolder(row, countMap.get(row.id) ?? 0),
    ),
    newCount,
  });
}

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const body: unknown = await request.json();
    const parsed = createFolderSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid folder name' },
        { status: 400 },
      );
    }

    await ensureHouseholdSystemFolders(auth.user.householdId);

    const name = parsed.data.name;
    const slug = slugifyFolderName(name);
    if (!slug) {
      return NextResponse.json(
        { error: 'Folder name must include at least one letter or number' },
        { status: 400 },
      );
    }

    const existing = await db
      .select({ id: folders.id })
      .from(folders)
      .where(
        and(
          eq(folders.householdId, auth.user.householdId),
          eq(folders.slug, slug),
        ),
      )
      .limit(1);

    if (existing[0]) {
      return NextResponse.json(
        { error: 'A folder with that name already exists' },
        { status: 409 },
      );
    }

    const id = crypto.randomUUID();
    await db.insert(folders).values({
      id,
      householdId: auth.user.householdId,
      name,
      slug,
      isSystem: false,
      sortOrder: 100,
    });

    const created = await db
      .select()
      .from(folders)
      .where(eq(folders.id, id))
      .limit(1);

    broadcastHouseholdEvent(auth.user.householdId, 'folders');

    return NextResponse.json(
      { folder: created[0] ? serializeFolder(created[0], 0) : null },
      { status: 201 },
    );
  } catch (err) {
    console.error('[api/folders POST] error:', err);
    return NextResponse.json(
      { error: 'Failed to create folder' },
      { status: 500 },
    );
  }
}
