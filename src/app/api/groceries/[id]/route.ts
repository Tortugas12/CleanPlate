import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { groceryItems } from '@/db/schema';
import { requireAuth } from '@/server/auth';
import { broadcastHouseholdEvent } from '@/server/events';

export const dynamic = 'force-dynamic';

const patchSchema = z.object({
  isChecked: z.boolean().optional(),
  name: z.string().trim().min(1).max(160).optional(),
  aisle: z.string().trim().min(1).max(64).optional(),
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
        { error: parsed.error.issues[0]?.message || 'Invalid update' },
        { status: 400 },
      );
    }

    const updates: Partial<typeof groceryItems.$inferInsert> = {};
    if (parsed.data.isChecked !== undefined) {
      updates.isChecked = parsed.data.isChecked;
    }
    if (parsed.data.name !== undefined) updates.name = parsed.data.name;
    if (parsed.data.aisle !== undefined) updates.aisle = parsed.data.aisle;

    await db
      .update(groceryItems)
      .set(updates)
      .where(
        and(
          eq(groceryItems.id, id),
          eq(groceryItems.householdId, auth.user.householdId),
        ),
      );

    broadcastHouseholdEvent(auth.user.householdId, 'groceries');
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[api/groceries/[id] PATCH] error:', err);
    return NextResponse.json(
      { error: 'Failed to update grocery item' },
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
    .delete(groceryItems)
    .where(
      and(
        eq(groceryItems.id, id),
        eq(groceryItems.householdId, auth.user.householdId),
      ),
    );

  broadcastHouseholdEvent(auth.user.householdId, 'groceries');
  return NextResponse.json({ ok: true });
}
