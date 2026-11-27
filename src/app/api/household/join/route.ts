import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { households, users } from '@/db/schema';
import { requireAuth, setSessionCookie } from '@/server/auth';

const joinSchema = z.object({
  inviteCode: z.string().trim().length(6, 'Invite code must be 6 characters'),
});

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const body: unknown = await request.json();
    const parsed = joinSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid invite code' },
        { status: 400 },
      );
    }

    const code = parsed.data.inviteCode.toUpperCase();
    const found = await db
      .select()
      .from(households)
      .where(eq(households.inviteCode, code))
      .limit(1);

    const target = found[0];
    if (!target) {
      return NextResponse.json(
        { error: 'Household invite code not found' },
        { status: 404 },
      );
    }

    await db
      .update(users)
      .set({ householdId: target.id })
      .where(eq(users.id, auth.user.id));

    await setSessionCookie(auth.user.id, target.id);

    return NextResponse.json({
      household: {
        id: target.id,
        name: target.name,
        inviteCode: target.inviteCode,
      },
    });
  } catch (err) {
    console.error('[household/join] error:', err);
    return NextResponse.json(
      { error: 'Failed to switch household' },
      { status: 500 },
    );
  }
}
