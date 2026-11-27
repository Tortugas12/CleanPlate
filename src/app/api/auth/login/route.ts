import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { households, users } from '@/db/schema';
import { setSessionCookie, verifyPassword } from '@/server/auth';

const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

export async function POST(request: Request) {
  try {
    const body: unknown = await request.json();
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid credentials' },
        { status: 400 },
      );
    }

    const email = parsed.data.email.toLowerCase();
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
        passwordHash: users.passwordHash,
        householdId: users.householdId,
        householdName: households.name,
        inviteCode: households.inviteCode,
      })
      .from(users)
      .innerJoin(households, eq(users.householdId, households.id))
      .where(eq(users.email, email))
      .limit(1);

    const record = rows[0];
    if (!record) {
      return NextResponse.json(
        { error: 'Invalid email or password' },
        { status: 401 },
      );
    }

    const valid = await verifyPassword(parsed.data.password, record.passwordHash);
    if (!valid) {
      return NextResponse.json(
        { error: 'Invalid email or password' },
        { status: 401 },
      );
    }

    await setSessionCookie(record.id, record.householdId);

    return NextResponse.json({
      user: {
        id: record.id,
        email: record.email,
        displayName: record.displayName,
        householdId: record.householdId,
        householdName: record.householdName,
        inviteCode: record.inviteCode,
      },
    });
  } catch (err) {
    console.error('[auth/login] error:', err);
    return NextResponse.json(
      { error: 'Unable to sign in right now. Check database connection.' },
      { status: 500 },
    );
  }
}
