import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { pantryItems } from '@/db/schema';
import { normalizeIngredientName } from '@/domain/pantryMatch';
import { requireAuth } from '@/server/auth';
import { broadcastHouseholdEvent } from '@/server/events';

export const dynamic = 'force-dynamic';

const patchSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  category: z.string().trim().min(1).max(64).optional(),
  inStock: z.boolean().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  const { id } = await context.params;
  try {
    const body: unknown = await request.json();
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid pantry update' },
        { status: 400 },
      );
    }

    const updates: Partial<typeof pantryItems.$inferInsert> = {};
    if (parsed.data.name !== undefined) {
      updates.name = parsed.data.name;
      updates.normalizedName = normalizeIngredientName(parsed.data.name);
    }
    if (parsed.data.category !== undefined) {
      updates.category = parsed.data.category;
    }
    if (parsed.data.inStock !== undefined) {
      updates.inStock = parsed.data.inStock;
    }

    await db
      .update(pantryItems)
      .set(updates)
      .where(
        and(
          eq(pantryItems.id, id),
          eq(pantryItems.householdId, auth.user.householdId),
        ),
      );

    broadcastHouseholdEvent(auth.user.householdId, 'pantry');
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[api/pantry/[id] PATCH] error:', err);
    return NextResponse.json(
      { error: 'Failed to update pantry item' },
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
  await db
    .delete(pantryItems)
    .where(
      and(
        eq(pantryItems.id, id),
        eq(pantryItems.householdId, auth.user.householdId),
      ),
    );

  broadcastHouseholdEvent(auth.user.householdId, 'pantry');
  return NextResponse.json({ ok: true });
}
