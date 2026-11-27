import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { pantryItems } from '@/db/schema';
import { guessAisle } from '@/domain/jsonld';
import { normalizeIngredientName } from '@/domain/pantryMatch';
import type { PantryItemRecord } from '@/domain/types';
import { requireAuth } from '@/server/auth';
import { broadcastHouseholdEvent } from '@/server/events';

export const dynamic = 'force-dynamic';

const singleItemSchema = z.object({
  name: z.string().trim().min(1, 'Item name is required').max(160),
  category: z.string().trim().max(64).optional(),
  inStock: z.boolean().optional().default(true),
});

const postBodySchema = z.union([
  singleItemSchema,
  z.object({
    items: z.array(singleItemSchema).min(1).max(50),
  }),
]);

function serializePantry(row: typeof pantryItems.$inferSelect): PantryItemRecord {
  return {
    id: row.id,
    householdId: row.householdId,
    name: row.name,
    normalizedName: row.normalizedName,
    category: row.category,
    inStock: Boolean(row.inStock),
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
    .from(pantryItems)
    .where(eq(pantryItems.householdId, auth.user.householdId))
    .orderBy(asc(pantryItems.category), asc(pantryItems.name));

  return NextResponse.json({
    items: rows.map(serializePantry),
  });
}

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const body: unknown = await request.json();
    const parsed = postBodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid pantry item' },
        { status: 400 },
      );
    }

    const toInsert = 'items' in parsed.data ? parsed.data.items : [parsed.data];

    for (const item of toInsert) {
      const normalized = normalizeIngredientName(item.name);
      if (!normalized) continue;
      const category = item.category?.trim() || guessAisle(item.name);

      await db
        .insert(pantryItems)
        .values({
          id: crypto.randomUUID(),
          householdId: auth.user.householdId,
          name: item.name.trim(),
          normalizedName: normalized,
          category,
          inStock: item.inStock,
        })
        .onDuplicateKeyUpdate({
          set: {
            name: item.name.trim(),
            category,
            inStock: item.inStock,
          },
        });
    }

    broadcastHouseholdEvent(auth.user.householdId, 'pantry');

    const rows = await db
      .select()
      .from(pantryItems)
      .where(eq(pantryItems.householdId, auth.user.householdId))
      .orderBy(asc(pantryItems.category), asc(pantryItems.name));

    return NextResponse.json(
      { items: rows.map(serializePantry) },
      { status: 201 },
    );
  } catch (err) {
    console.error('[api/pantry POST] error:', err);
    return NextResponse.json(
      { error: 'Failed to save pantry item' },
      { status: 500 },
    );
  }
}
