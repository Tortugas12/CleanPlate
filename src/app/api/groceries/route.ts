import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, parseJsonColumn } from '@/db';
import { groceryItems } from '@/db/schema';
import { guessAisle } from '@/domain/jsonld';
import { normalizeIngredientName } from '@/domain/pantryMatch';
import type { GroceryItemRecord } from '@/domain/types';
import { requireAuth } from '@/server/auth';
import { broadcastHouseholdEvent } from '@/server/events';

export const dynamic = 'force-dynamic';

const singleItemSchema = z.object({
  name: z.string().trim().min(1, 'Item name is required').max(160),
  quantity: z.number().finite().positive().nullable().optional().default(null),
  unit: z.string().trim().max(40).nullable().optional().default(null),
  aisle: z.string().trim().max(64).optional(),
  sourceRecipeId: z.string().optional(),
});

const postSchema = z.union([
  singleItemSchema,
  z.object({
    items: z.array(singleItemSchema).min(1).max(100),
  }),
]);

function serializeGrocery(
  row: typeof groceryItems.$inferSelect,
): GroceryItemRecord {
  return {
    id: row.id,
    householdId: row.householdId,
    name: row.name,
    normalizedName: row.normalizedName,
    quantity: row.quantity !== null ? Number(row.quantity) : null,
    unit: row.unit,
    aisle: row.aisle,
    isChecked: Boolean(row.isChecked),
    sourceRecipeIds: parseJsonColumn<string[]>(row.sourceRecipeIds, []),
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : String(row.createdAt),
  };
}

export async function GET() {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const rows = await db
    .select()
    .from(groceryItems)
    .where(eq(groceryItems.householdId, auth.user.householdId))
    .orderBy(asc(groceryItems.aisle), asc(groceryItems.name));

  return NextResponse.json({
    items: rows.map(serializeGrocery),
  });
}

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const body: unknown = await request.json();
    const parsed = postSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid grocery item' },
        { status: 400 },
      );
    }

    const incoming = 'items' in parsed.data ? parsed.data.items : [parsed.data];

    const values = incoming
      .map((item) => {
        const normalized = normalizeIngredientName(item.name);
        if (!normalized) return null;
        return {
          id: crypto.randomUUID(),
          householdId: auth.user.householdId,
          name: item.name.trim(),
          normalizedName: normalized,
          quantity:
            item.quantity !== null && item.quantity !== undefined
              ? item.quantity.toFixed(2)
              : null,
          unit: item.unit?.trim() || null,
          aisle: item.aisle?.trim() || guessAisle(item.name),
          isChecked: false,
          sourceRecipeIds: item.sourceRecipeId ? [item.sourceRecipeId] : [],
        };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null);

    if (values.length > 0) {
      await db.insert(groceryItems).values(values);
      broadcastHouseholdEvent(auth.user.householdId, 'groceries');
    }

    const rows = await db
      .select()
      .from(groceryItems)
      .where(eq(groceryItems.householdId, auth.user.householdId))
      .orderBy(asc(groceryItems.aisle), asc(groceryItems.name));

    return NextResponse.json(
      { items: rows.map(serializeGrocery) },
      { status: 201 },
    );
  } catch (err) {
    console.error('[api/groceries POST] error:', err);
    return NextResponse.json(
      { error: 'Failed to add grocery items' },
      { status: 500 },
    );
  }
}

export async function DELETE() {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  await db
    .delete(groceryItems)
    .where(
      and(
        eq(groceryItems.householdId, auth.user.householdId),
        eq(groceryItems.isChecked, true),
      ),
    );

  broadcastHouseholdEvent(auth.user.householdId, 'groceries');
  return NextResponse.json({ ok: true });
}
