import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { households, users } from '@/db/schema';
import {
  generateInviteCode,
  hashPassword,
  setSessionCookie,
} from '@/server/auth';

const registerSchema = z.object({
  email: z.string().trim().email('Enter a valid email address').max(255),
  displayName: z.string().trim().min(1, 'Name is required').max(100),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  mode: z.enum(['create', 'join']).default('create'),
  householdName: z.string().trim().max(120).optional(),
  inviteCode: z.string().trim().max(8).optional(),
});

export async function POST(request: Request) {
  try {
    const body: unknown = await request.json();
    const parsed = registerSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid registration data' },
        { status: 400 },
      );
    }

    const email = parsed.data.email.toLowerCase();
    const existingUser = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (existingUser.length > 0) {
      return NextResponse.json(
        { error: 'An account with this email already exists' },
        { status: 409 },
      );
    }

    let householdId: string;
    let householdName: string;
    let inviteCode: string;

    if (parsed.data.mode === 'join') {
      const code = (parsed.data.inviteCode || '').trim().toUpperCase();
      if (code.length !== 6) {
        return NextResponse.json(
          { error: 'Enter a valid 6-character household invite code' },
          { status: 400 },
        );
      }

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

      householdId = target.id;
      householdName = target.name;
      inviteCode = target.inviteCode;
    } else {
      householdId = crypto.randomUUID();
      householdName =
        parsed.data.householdName?.trim() || `${parsed.data.displayName}'s Kitchen`;
      inviteCode = generateInviteCode();

      await db.insert(households).values({
        id: householdId,
        name: householdName,
        inviteCode,
      });
    }

    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(parsed.data.password);

    await db.insert(users).values({
      id: userId,
      householdId,
      email,
      displayName: parsed.data.displayName,
      passwordHash,
    });

    await setSessionCookie(userId, householdId);

    return NextResponse.json(
      {
        user: {
          id: userId,
          email,
          displayName: parsed.data.displayName,
          householdId,
          householdName,
          inviteCode,
        },
      },
      { status: 201 },
    );
  } catch (err) {
    console.error('[auth/register] error:', err);
    return NextResponse.json(
      { error: 'Unable to complete registration. Check database connection.' },
      { status: 500 },
    );
  }
}
