import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { groceryItems, pantryItems } from '@/db/schema';
import { requireAuth } from '@/server/auth';
import { broadcastHouseholdEvent } from '@/server/events';

export const dynamic = 'force-dynamic';

export async function POST() {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const checked = await db
      .select()
      .from(groceryItems)
      .where(
        and(
          eq(groceryItems.householdId, auth.user.householdId),
          eq(groceryItems.isChecked, true),
        ),
      );

    if (checked.length === 0) {
      return NextResponse.json({ movedCount: 0 });
    }

    for (const item of checked) {
      await db
        .insert(pantryItems)
        .values({
          id: crypto.randomUUID(),
          householdId: auth.user.householdId,
          name: item.name,
          normalizedName: item.normalizedName,
          category: item.aisle,
          inStock: true,
        })
        .onDuplicateKeyUpdate({
          set: {
            inStock: true,
            category: item.aisle,
          },
        });
    }

    await db
      .delete(groceryItems)
      .where(
        and(
          eq(groceryItems.householdId, auth.user.householdId),
          eq(groceryItems.isChecked, true),
        ),
      );

    broadcastHouseholdEvent(auth.user.householdId, 'pantry');
    broadcastHouseholdEvent(auth.user.householdId, 'groceries');

    return NextResponse.json({ movedCount: checked.length });
  } catch (err) {
    console.error('[api/groceries/move-to-pantry POST] error:', err);
    return NextResponse.json(
      { error: 'Failed to move checked items to Pantry' },
      { status: 500 },
    );
  }
}
